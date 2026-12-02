// 生命周期 Hook 管理端业务层（ADR-0027）：CRUD、测试、交付记录、手动重试。
// 执行逻辑在 @openvod/hooks/runner；本文件只做 zod 校验、DB 读写与 DTO 映射。
import {
  CreateHookRequest,
  HookTestRequest,
  UpdateHookRequest,
  z,
  type HookDeliveryDetail,
  type HookDeliverySummary,
  type HookDTOValue,
} from "@openvod/contracts";
import { getDb } from "@openvod/db";
import { HOOK_EVENT_NAMES, type HookEventName } from "@openvod/shared";
import {
  canRunAsRoot,
  cleanupExpiredDeliveries,
  HookRunnerError,
  recoverStaleDeliveries,
  retryHookDelivery,
  testHook,
} from "@openvod/hooks/runner";
import { apiError } from "./envelope";

const db = getDb<any>();

export class HookError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

type HookRow = {
  id: string;
  name: string;
  script: string;
  runAs: "CURRENT" | "ROOT";
  runtime: "BASH" | "BUN";
  timeoutMs: number;
  sortOrder: number;
  enabled: boolean;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  triggers: Array<{ event: string }>;
};

type DeliveryRow = {
  id: string;
  hookId: string | null;
  hookName: string;
  event: string;
  eventId: string;
  dedupeKey: string | null;
  status: string;
  payload: unknown;
  runAs: "CURRENT" | "ROOT";
  runtime: "BASH" | "BUN";
  isTest: boolean;
  exitCode: number | null;
  stdout: string | null;
  stderr: string | null;
  error: string | null;
  durationMs: number | null;
  attempt: number;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
  return `${path}${issue?.message ?? "请求体校验失败"}`;
}

function isRecordNotFound(e: unknown): boolean {
  return (e as { code?: string }).code === "P2025";
}

function iso(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

function sortEvents(events: readonly string[]): HookEventName[] {
  const set = new Set(events);
  return HOOK_EVENT_NAMES.filter((event) => set.has(event));
}

export function hookRowToDto(row: HookRow): HookDTOValue {
  return {
    id: row.id,
    name: row.name,
    script: row.script,
    run_as: row.runAs,
    runtime: row.runtime,
    timeout_ms: row.timeoutMs,
    sort_order: row.sortOrder,
    enabled: row.enabled,
    events: sortEvents(row.triggers.map((t) => t.event)),
    created_by: row.createdBy,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function deliverySummary(row: DeliveryRow): HookDeliverySummary {
  return {
    id: row.id,
    hook_id: row.hookId,
    hook_name: row.hookName,
    event: row.event,
    event_id: row.eventId,
    dedupe_key: row.dedupeKey,
    status: row.status as HookDeliverySummary["status"],
    run_as: row.runAs,
    runtime: row.runtime,
    is_test: row.isTest,
    exit_code: row.exitCode,
    error: row.error,
    duration_ms: row.durationMs,
    attempt: row.attempt,
    created_at: row.createdAt.toISOString(),
    started_at: iso(row.startedAt),
    finished_at: iso(row.finishedAt),
  };
}

function deliveryDetail(row: DeliveryRow): HookDeliveryDetail {
  return {
    ...deliverySummary(row),
    payload: row.payload,
    stdout: row.stdout,
    stderr: row.stderr,
  };
}

const HOOK_INCLUDE = {
  triggers: { select: { event: true } },
} as const;

const DELIVERY_SUMMARY_SELECT = {
  id: true,
  hookId: true,
  hookName: true,
  event: true,
  eventId: true,
  dedupeKey: true,
  status: true,
  runAs: true,
  runtime: true,
  isTest: true,
  exitCode: true,
  error: true,
  durationMs: true,
  attempt: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
} as const;

export interface HookListItem extends HookDTOValue {
  latest_delivery: HookDeliverySummary | null;
}

export async function listHooks(): Promise<{
  total: number;
  items: HookListItem[];
  can_run_as_root: boolean;
}> {
  await recoverStaleDeliveries();
  const rows = await db.hook.findMany({
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    include: {
      ...HOOK_INCLUDE,
      deliveries: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: DELIVERY_SUMMARY_SELECT,
      },
    },
  });
  const items = rows.map((row: HookRow & { deliveries: DeliveryRow[] }) => ({
    ...hookRowToDto(row),
    latest_delivery: row.deliveries[0] ? deliverySummary(row.deliveries[0]) : null,
  }));
  return { total: items.length, items, can_run_as_root: canRunAsRoot() };
}

export async function getHook(id: string): Promise<HookDTOValue> {
  const row = await db.hook
    .findUnique({ where: { id }, include: HOOK_INCLUDE })
    .catch(() => null);
  if (!row) throw new HookError("not_found", `事件不存在：${id}`, 404);
  return hookRowToDto(row);
}

export async function createHook(body: unknown, createdBy: string): Promise<HookDTOValue> {
  const parsed = CreateHookRequest.safeParse(body);
  if (!parsed.success) throw new HookError("bad_request", firstIssue(parsed.error), 400);
  const input = parsed.data;
  try {
    const row = await db.hook.create({
      data: {
        name: input.name,
        script: input.script,
        runtime: input.runtime,
        runAs: input.run_as,
        timeoutMs: input.timeout_ms,
        sortOrder: input.sort_order,
        enabled: input.enabled,
        createdBy,
        triggers: { create: input.events.map((event) => ({ event })) },
      },
      include: HOOK_INCLUDE,
    });
    return hookRowToDto(row);
  } catch (e) {
    throw new HookError("internal", `创建事件失败：${(e as Error).message}`, 500);
  }
}

export async function updateHook(id: string, body: unknown): Promise<HookDTOValue> {
  const parsed = UpdateHookRequest.safeParse(body);
  if (!parsed.success) throw new HookError("bad_request", firstIssue(parsed.error), 400);
  const input = parsed.data;
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.script !== undefined) data.script = input.script;
  if (input.runtime !== undefined) data.runtime = input.runtime;
  if (input.run_as !== undefined) data.runAs = input.run_as;
  if (input.timeout_ms !== undefined) data.timeoutMs = input.timeout_ms;
  if (input.sort_order !== undefined) data.sortOrder = input.sort_order;
  if (input.enabled !== undefined) data.enabled = input.enabled;
  if (input.events !== undefined) {
    data.triggers = {
      deleteMany: {},
      create: input.events.map((event) => ({ event })),
    };
  }
  try {
    const row = await db.hook.update({ where: { id }, data, include: HOOK_INCLUDE });
    return hookRowToDto(row);
  } catch (e) {
    if (isRecordNotFound(e)) throw new HookError("not_found", `事件不存在：${id}`, 404);
    throw new HookError("internal", `更新事件失败：${(e as Error).message}`, 500);
  }
}

export async function deleteHook(id: string): Promise<{ id: string }> {
  try {
    await db.hook.delete({ where: { id } });
  } catch (e) {
    if (isRecordNotFound(e)) throw new HookError("not_found", `事件不存在：${id}`, 404);
    throw new HookError("internal", `删除事件失败：${(e as Error).message}`, 500);
  }
  return { id };
}

export async function testHookById(id: string, body: unknown): Promise<HookDeliveryDetail> {
  const parsed = HookTestRequest.safeParse(body);
  if (!parsed.success) throw new HookError("bad_request", firstIssue(parsed.error), 400);
  try {
    const row = (await testHook(id, parsed.data.event as HookEventName)) as DeliveryRow;
    return deliveryDetail(row);
  } catch (e) {
    throw runnerError(e, "测试执行失败");
  }
}

export interface DeliveryQuery {
  hookId?: string | null;
  event?: string | null;
  status?: string | null;
  isTest?: boolean | null;
  limit?: number;
}

export async function listDeliveries(query: DeliveryQuery = {}): Promise<{
  total: number;
  items: HookDeliverySummary[];
}> {
  await recoverStaleDeliveries();
  const where: Record<string, unknown> = {};
  if (query.hookId) where.hookId = query.hookId;
  if (query.event) where.event = query.event;
  if (query.status) where.status = query.status;
  if (query.isTest != null) where.isTest = query.isTest;
  try {
    const take = Math.max(1, Math.min(200, query.limit ?? 100));
    const [rows, total] = await Promise.all([
      db.hookDelivery.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take,
        select: DELIVERY_SUMMARY_SELECT,
      }),
      db.hookDelivery.count({ where }),
    ]);
    return { total, items: rows.map((row: DeliveryRow) => deliverySummary(row)) };
  } catch (e) {
    throw new HookError("internal", `读取交付记录失败：${(e as Error).message}`, 500);
  }
}

export async function getDelivery(id: string): Promise<HookDeliveryDetail> {
  const row = await db.hookDelivery.findUnique({ where: { id } }).catch(() => null);
  if (!row) throw new HookError("not_found", `交付记录不存在：${id}`, 404);
  return deliveryDetail(row);
}

export async function retryDelivery(id: string): Promise<HookDeliveryDetail> {
  try {
    const row = (await retryHookDelivery(id)) as DeliveryRow;
    return deliveryDetail(row);
  } catch (e) {
    throw runnerError(e, "重试失败");
  }
}

export async function cleanupDeliveries(): Promise<{ deleted: number }> {
  try {
    return { deleted: await cleanupExpiredDeliveries() };
  } catch (e) {
    throw new HookError("internal", `清理交付记录失败：${(e as Error).message}`, 500);
  }
}

function runnerError(e: unknown, fallback: string): HookError {
  if (e instanceof HookRunnerError) return new HookError(e.code, e.message, e.status);
  return new HookError("internal", `${fallback}：${(e as Error)?.message ?? "未知错误"}`, 500);
}

export function hookErrorResponse(e: unknown): ReturnType<typeof apiError> {
  if (e instanceof HookError) return apiError(e.code, e.message, e.status);
  console.error("[hooks] unexpected error:", e);
  return apiError("internal", (e as Error)?.message ?? "内部错误", 500);
}

// 供 UI 类型引用，避免组件侧再从 contracts 推一遍
export type { HookDeliverySummary, HookDTOValue };
