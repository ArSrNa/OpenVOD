// Hook 执行器（ADR-0027）：仅服务端可引用。
// 职责：事件 → 查匹配 Hook → 落交付记录 → 写临时脚本 → bash 执行 → 截断输出 → 更新状态。
// 安全边界（ADR-0027 §5）：子进程环境只保留 PATH / HOME / LANG / TZ / OPENVOD_*，
// 绝不继承 process.env；脚本不拼进 sh -c，避免变量注入。
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getDb } from "@openvod/db";
import { HOOK_LIMITS, type HookEventName, type HookRunAs, type HookRuntime } from "@openvod/shared";
import {
  buildMockPayload,
  HOOK_EVENT_META,
  isHookEventName,
  type HookEventPayload,
  type HookVariableKey,
} from "./events";

type Db = any;

interface HookRow {
  id: string;
  name: string;
  script: string;
  runAs: HookRunAs;
  runtime: HookRuntime;
  timeoutMs: number;
  sortOrder: number;
  enabled: boolean;
}

export type HookDeliveryStatus = "PENDING" | "RUNNING" | "SUCCESS" | "FAILED" | "TIMEOUT";

export interface HookDeliveryRow {
  id: string;
  hookId: string | null;
  hookName: string;
  event: string;
  eventId: string;
  dedupeKey: string | null;
  status: HookDeliveryStatus;
  payload: unknown;
  runAs: HookRunAs;
  runtime: HookRuntime;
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
}

export class HookRunnerError extends Error {
  constructor(
    readonly code: "not_found" | "bad_request" | "conflict" | "internal",
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

function db(): Db {
  return getDb<Db>();
}

/** 当前进程能否按 root 执行（admin / worker 都在容器内跑，通常可以） */
export function canRunAsRoot(): boolean {
  return typeof process.getuid === "function" && process.getuid() === 0;
}

// ---- 进程内并发上限（ADR-0027 §2：默认 4，超出内存排队） ----

let activeExecutions = 0;
const waiters: Array<() => void> = [];

async function acquireSlot(): Promise<void> {
  if (activeExecutions < HOOK_LIMITS.maxConcurrent) {
    activeExecutions += 1;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  activeExecutions += 1;
}

function releaseSlot(): void {
  activeExecutions = Math.max(0, activeExecutions - 1);
  const next = waiters.shift();
  if (next) next();
}

// ---- 环境变量与输出（导出供单测） ----

function asString(value: unknown): string {
  return value == null ? "" : String(value);
}

/** 按 payload 生成 OPENVOD_* 环境（内容与 stdin JSON 一致） */
export function buildHookEnv(payload: HookEventPayload, home: string): Record<string, string> {
  const values: Record<HookVariableKey, string> = {
    event: payload.event,
    eventName: HOOK_EVENT_META[payload.event]?.label ?? "",
    eventId: payload.event_id,
    dedupeKey: asString(payload.dedupe_key),
    occurredAt: payload.occurred_at,
    mediaId: asString(payload.media?.id),
    mediaTitle: asString(payload.media?.title),
    mediaType: asString(payload.media?.type),
    filename: asString(payload.upload?.filename ?? payload.media?.title),
    sourceKey: asString(payload.upload?.source_key),
    sourceSize: asString(payload.upload?.size),
    jobId: asString(payload.transcode?.job_id),
    jobStatus: asString(payload.transcode?.status),
    templateId: asString(payload.transcode?.template_id ?? payload.product_deleted?.template_id),
    templateName: asString(payload.transcode?.template_name),
    outputPrefix: asString(payload.output?.prefix),
    error: asString(payload.error),
    attempt: asString(payload.transcode?.attempt),
    changes: (payload.changes ?? []).join(","),
    durationMs: asString(payload.metadata?.duration_ms),
    width: asString(payload.metadata?.width),
    height: asString(payload.metadata?.height),
    probeKey: asString(payload.metadata?.probe_key),
    trackId: asString(payload.subtitle?.track_id ?? payload.lyrics?.track_id),
    trackLabel: asString(payload.subtitle?.label ?? payload.lyrics?.label),
    trackLang: asString(payload.subtitle?.lang),
    trackAction: asString(payload.subtitle?.action ?? payload.lyrics?.action),
    isDefault: asString(payload.subtitle?.is_default ?? payload.lyrics?.is_default),
    contentVersion: asString(payload.subtitle?.content_version ?? payload.lyrics?.content_version),
    visibleTemplateIds: (payload.product_settings?.visible_template_ids ?? []).join(","),
    defaultTemplateId: asString(payload.product_settings?.default_template_id),
    productObjects: asString(payload.product_deleted?.objects),
    productBytes: asString(payload.product_deleted?.bytes),
    userId: asString(payload.user?.id),
    username: asString(payload.user?.username),
    userDisplayName: asString(payload.user?.display_name),
    userStatus: asString(payload.user?.status),
    revokedSessions: asString(payload.user?.revoked_sessions),
    payload: JSON.stringify(payload),
  };
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: process.env.LANG ?? "C.UTF-8",
    TZ: process.env.TZ ?? "",
  };
  for (const [key, def] of Object.entries(HOOK_VARIABLE_ENV)) {
    env[def] = values[key as HookVariableKey];
  }
  return env;
}

const HOOK_VARIABLE_ENV: Record<HookVariableKey, string> = {
  event: "OPENVOD_EVENT",
  eventName: "OPENVOD_EVENT_NAME",
  eventId: "OPENVOD_EVENT_ID",
  dedupeKey: "OPENVOD_DEDUPE_KEY",
  occurredAt: "OPENVOD_OCCURRED_AT",
  mediaId: "OPENVOD_MEDIA_ID",
  mediaTitle: "OPENVOD_MEDIA_TITLE",
  mediaType: "OPENVOD_MEDIA_TYPE",
  filename: "OPENVOD_FILENAME",
  sourceKey: "OPENVOD_SOURCE_KEY",
  sourceSize: "OPENVOD_SOURCE_SIZE",
  jobId: "OPENVOD_JOB_ID",
  jobStatus: "OPENVOD_JOB_STATUS",
  templateId: "OPENVOD_TEMPLATE_ID",
  templateName: "OPENVOD_TEMPLATE_NAME",
  outputPrefix: "OPENVOD_OUTPUT_PREFIX",
  error: "OPENVOD_ERROR",
  attempt: "OPENVOD_ATTEMPT",
  changes: "OPENVOD_CHANGES",
  durationMs: "OPENVOD_DURATION_MS",
  width: "OPENVOD_WIDTH",
  height: "OPENVOD_HEIGHT",
  probeKey: "OPENVOD_PROBE_KEY",
  trackId: "OPENVOD_TRACK_ID",
  trackLabel: "OPENVOD_TRACK_LABEL",
  trackLang: "OPENVOD_TRACK_LANG",
  trackAction: "OPENVOD_TRACK_ACTION",
  isDefault: "OPENVOD_IS_DEFAULT",
  contentVersion: "OPENVOD_CONTENT_VERSION",
  visibleTemplateIds: "OPENVOD_VISIBLE_TEMPLATE_IDS",
  defaultTemplateId: "OPENVOD_DEFAULT_TEMPLATE_ID",
  productObjects: "OPENVOD_PRODUCT_OBJECTS",
  productBytes: "OPENVOD_PRODUCT_BYTES",
  userId: "OPENVOD_USER_ID",
  username: "OPENVOD_USERNAME",
  userDisplayName: "OPENVOD_USER_DISPLAY_NAME",
  userStatus: "OPENVOD_USER_STATUS",
  revokedSessions: "OPENVOD_REVOKED_SESSIONS",
  payload: "OPENVOD_PAYLOAD",
};

/** 按字节截断（UTF-8 字符不会被劈成替换符：截断点回退到字符边界） */
export function truncateOutput(text: string, limit = HOOK_LIMITS.outputBytes): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= limit) return text;
  let end = limit;
  // 0x80 结尾说明截断落在多字节字符中间：继续回退
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
}

function killGroup(pid: number | undefined): void {
  if (!pid) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // 进程已退出 / 没有独立进程组
  }
}

interface ExecOutcome {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  error: string | null;
  timedOut: boolean;
}

export interface HookRuntimeSpec {
  fileName: string;
  command: string;
  args: string[];
}

/** 脚本文件与解释器（导出供单测）：Bash 与 Bun 共用同一套环境 / stdin / 超时语义 */
export function hookRuntimeSpec(runtime: HookRuntime): HookRuntimeSpec {
  return runtime === "BUN"
    ? { fileName: "hook.ts", command: "bun", args: ["run"] }
    : { fileName: "hook.sh", command: "bash", args: ["--noprofile", "--norc"] };
}

async function runScript(
  hook: Pick<HookRow, "script" | "runAs" | "runtime" | "timeoutMs" | "name">,
  payload: HookEventPayload,
): Promise<ExecOutcome> {
  const timeoutMs = Math.min(
    Math.max(1_000, hook.timeoutMs || HOOK_LIMITS.timeoutMs),
    HOOK_LIMITS.maxTimeoutMs,
  );
  if (hook.runAs === "ROOT" && !canRunAsRoot()) {
    return {
      exitCode: null,
      stdout: "",
      stderr: "",
      error: "执行进程不是 root，无法按 root 运行",
      timedOut: false,
    };
  }

  const dir = await mkdtemp(join(tmpdir(), "openvod-hook-"));
  const spec = hookRuntimeSpec(hook.runtime);
  const scriptPath = join(dir, spec.fileName);
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;

  const collect = (chunks: Buffer[], chunk: Buffer, current: number): number => {
    // 整块收下（上限 << 单次管道块），由 truncateOutput 按字符边界截断，避免劈裂多字节字符
    if (current >= HOOK_LIMITS.outputBytes) return current;
    chunks.push(chunk);
    return current + chunk.length;
  };

  let child: ReturnType<typeof spawn> | null = null;
  let timedOut = false;
  let spawnError: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  try {
    await writeFile(scriptPath, hook.script, { mode: 0o700 });
    const env = buildHookEnv(payload, dir);
    const proc = spawn(spec.command, [...spec.args, scriptPath], {
      cwd: dir,
      env: env as unknown as NodeJS.ProcessEnv,
      detached: true,
      stdio: ["pipe", "pipe", "pipe"],
      ...(hook.runAs === "ROOT" ? { uid: 0, gid: 0 } : {}),
    });
    child = proc;

    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      proc.once("error", (err) => {
        spawnError = err.message;
        resolve({ code: null, signal: null });
      });
      // 用 exit 而不是 close：脚本把后台进程留在管道上时，close 会一直等到超时
      proc.once("exit", (code, signal) => resolve({ code, signal }));
    });

    proc.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes = collect(stdoutChunks, chunk, stdoutBytes);
    });
    proc.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes = collect(stderrChunks, chunk, stderrBytes);
    });
    proc.stdin?.on("error", () => {
      // 脚本不读 stdin 就退出：EPIPE 不构成执行失败
    });
    proc.stdin?.end(JSON.stringify(payload));

    timer = setTimeout(() => {
      timedOut = true;
      killGroup(proc.pid);
    }, timeoutMs);
    timer.unref?.();

    const { code, signal } = await exit;
    return {
      exitCode: code,
      stdout: Buffer.concat(stdoutChunks).toString("utf8"),
      stderr: Buffer.concat(stderrChunks).toString("utf8"),
      error: spawnError
        ? `无法启动 ${spec.command}：${spawnError}`
        : timedOut
          ? `执行超时（${timeoutMs}ms）`
          : code === 0
            ? null
            : signal
              ? `脚本被信号终止：${signal}`
              : `退出码 ${code ?? "未知"}`,
      timedOut,
    };
  } finally {
    if (timer) clearTimeout(timer);
    // 无论成功 / 失败 / 超时都收掉整个进程组，避免脚本留下后台进程
    killGroup(child?.pid);
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// ---- 交付记录 ----

/** error 列在 MySQL 是 VARCHAR(191)：超长会 P2000，导致交付记录写不进状态 */
function clampError(message: string | null | undefined): string | null {
  if (!message) return null;
  const chars = [...message];
  if (chars.length <= 191) return message;
  return `${chars.slice(0, 80).join("")}…${chars.slice(chars.length - 110).join("")}`;
}

async function finishDelivery(
  id: string,
  status: HookDeliveryStatus,
  patch: {
    exitCode?: number | null;
    stdout?: string | null;
    stderr?: string | null;
    error?: string | null;
    durationMs?: number | null;
  } = {},
): Promise<void> {
  await db()
    .hookDelivery.update({
      where: { id },
      data: {
        status,
        finishedAt: new Date(),
        exitCode: patch.exitCode ?? null,
        stdout: patch.stdout ?? null,
        stderr: patch.stderr ?? null,
        error: clampError(patch.error),
        durationMs: patch.durationMs ?? null,
      },
    })
    .catch((e: unknown) => {
      console.error(`[hooks] 更新交付记录 ${id} 失败：${(e as Error).message}`);
    });
}

async function executeDelivery(delivery: HookDeliveryRow, hook: HookRow): Promise<void> {
  await acquireSlot();
  const startedAt = Date.now();
  await db()
    .hookDelivery.update({
      where: { id: delivery.id },
      data: { status: "RUNNING", startedAt: new Date() },
    })
    .catch(() => {});

  try {
    const payload = delivery.payload as HookEventPayload;
    const payloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (payloadBytes > HOOK_LIMITS.payloadBytes) {
      await finishDelivery(delivery.id, "FAILED", {
        error: `payload 超过 ${Math.floor(HOOK_LIMITS.payloadBytes / 1024)} KiB，未执行`,
        durationMs: 0,
      });
      return;
    }

    const outcome = await runScript(hook, payload);
    const status: HookDeliveryStatus = outcome.timedOut
      ? "TIMEOUT"
      : outcome.error
        ? "FAILED"
        : "SUCCESS";
    await finishDelivery(delivery.id, status, {
      exitCode: outcome.exitCode,
      stdout: truncateOutput(outcome.stdout),
      stderr: truncateOutput(outcome.stderr),
      error: outcome.error,
      durationMs: Date.now() - startedAt,
    });
    console.log(
      `[hooks] ${hook.name} ${delivery.event} → ${status}` +
        `（exit=${outcome.exitCode ?? "-"}，${Date.now() - startedAt}ms）`,
    );
  } catch (e) {
    await finishDelivery(delivery.id, "FAILED", {
      error: (e as Error).message,
      durationMs: Date.now() - startedAt,
    });
  } finally {
    releaseSlot();
  }
}

async function createDelivery(input: {
  hook: HookRow;
  payload: HookEventPayload;
  isTest: boolean;
  attempt: number;
}): Promise<HookDeliveryRow> {
  return (await db().hookDelivery.create({
    data: {
      hookId: input.hook.id,
      hookName: input.hook.name,
      event: input.payload.event,
      eventId: input.payload.event_id,
      dedupeKey: input.payload.dedupe_key ?? null,
      status: "PENDING",
      payload: input.payload,
      runAs: input.hook.runAs,
      runtime: input.hook.runtime,
      isTest: input.isTest,
      attempt: input.attempt,
    },
  })) as HookDeliveryRow;
}

export interface DispatchResult {
  matched: number;
  deliveryIds: string[];
}

/**
 * 派发一个事件：查匹配 Hook（按 sort_order 串行）→ 每个 Hook 建一条交付并执行。
 * 没有匹配 Hook 时不落库；查询失败只告警，不影响业务。
 */
export async function dispatchHookEvent(
  event: HookEventName,
  payload: HookEventPayload,
): Promise<DispatchResult> {
  if (!isHookEventName(event)) {
    console.warn(`[hooks] 未知事件 ${event}，跳过`);
    return { matched: 0, deliveryIds: [] };
  }
  let hooks: HookRow[];
  try {
    hooks = (await db().hook.findMany({
      where: { enabled: true, triggers: { some: { event } } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    })) as HookRow[];
  } catch (e) {
    console.warn(`[hooks] 查询事件 ${event} 的 Hook 失败：${(e as Error).message}`);
    return { matched: 0, deliveryIds: [] };
  }
  if (!hooks.length) return { matched: 0, deliveryIds: [] };

  const deliveryIds: string[] = [];
  for (const hook of hooks) {
    try {
      const delivery = await createDelivery({ hook, payload, isTest: false, attempt: 1 });
      deliveryIds.push(delivery.id);
      await executeDelivery(delivery, hook);
    } catch (e) {
      console.error(`[hooks] Hook ${hook.id} 交付失败：${(e as Error).message}`);
    }
  }
  return { matched: hooks.length, deliveryIds };
}

/** 测试执行：用注册表 mock payload，在 admin 进程跑一次，写 is_test 记录 */
export async function testHook(hookId: string, event: HookEventName): Promise<HookDeliveryRow> {
  if (!isHookEventName(event) || !HOOK_EVENT_META[event]) {
    throw new HookRunnerError("bad_request", `未知事件：${event}`, 400);
  }
  const hook = (await db()
    .hook.findUnique({ where: { id: hookId }, include: { triggers: { select: { event: true } } } })
    .catch(() => null)) as (HookRow & { triggers: Array<{ event: string }> }) | null;
  if (!hook) throw new HookRunnerError("not_found", `Hook 不存在：${hookId}`, 404);
  if (!hook.triggers.some((t) => t.event === event)) {
    throw new HookRunnerError("bad_request", "该 Hook 未订阅这个触发类型", 400);
  }
  const payload = buildMockPayload(event);
  const delivery = await createDelivery({ hook, payload, isTest: true, attempt: 1 });
  await executeDelivery(delivery, hook);
  return (await db().hookDelivery.findUnique({ where: { id: delivery.id } })) as HookDeliveryRow;
}

/** 手动重试：复制原 payload，使用 Hook 当前脚本与执行身份，追加新记录 */
export async function retryHookDelivery(deliveryId: string): Promise<HookDeliveryRow> {
  const previous = (await db()
    .hookDelivery.findUnique({ where: { id: deliveryId } })
    .catch(() => null)) as HookDeliveryRow | null;
  if (!previous) throw new HookRunnerError("not_found", `交付记录不存在：${deliveryId}`, 404);
  if (!previous.hookId) {
    throw new HookRunnerError("bad_request", "Hook 已删除，不能重试", 409);
  }
  const hook = (await db()
    .hook.findUnique({ where: { id: previous.hookId } })
    .catch(() => null)) as HookRow | null;
  if (!hook) throw new HookRunnerError("bad_request", "Hook 已删除，不能重试", 409);
  if (!hook.enabled) throw new HookRunnerError("bad_request", "Hook 已停用，不能重试", 409);

  const delivery = await createDelivery({
    hook,
    payload: previous.payload as HookEventPayload,
    isTest: previous.isTest,
    attempt: previous.attempt + 1,
  });
  await executeDelivery(delivery, hook);
  return (await db().hookDelivery.findUnique({ where: { id: delivery.id } })) as HookDeliveryRow;
}

/** 读时巡检：超过 5 分钟仍 PENDING / RUNNING 的记录标记失联（ADR-0027 §4） */
export async function recoverStaleDeliveries(): Promise<number> {
  const cutoff = new Date(Date.now() - HOOK_LIMITS.staleMs);
  try {
    const result = await db().hookDelivery.updateMany({
      where: { status: { in: ["PENDING", "RUNNING"] }, createdAt: { lt: cutoff } },
      data: { status: "FAILED", error: "stale", finishedAt: new Date() },
    });
    return result.count ?? 0;
  } catch (e) {
    console.warn(`[hooks] 失联巡检失败：${(e as Error).message}`);
    return 0;
  }
}

/** 清理超过保留期的交付记录（30 天，管理端维护操作触发） */
export async function cleanupExpiredDeliveries(): Promise<number> {
  const cutoff = new Date(Date.now() - HOOK_LIMITS.retentionDays * 24 * 60 * 60 * 1000);
  const result = await db().hookDelivery.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return result.count ?? 0;
}
