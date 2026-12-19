// 状态探测（ADR-0031）：分发端用 HTTP fetch 测延迟与响应，常驻 Worker 用心跳判断可达性。
// 探测数据全部落 S3（status/ 前缀），不写数据库；开关关闭时不探测、不写对象。
import {
  STATUS_PROBE_HISTORY_DEFAULT_HOURS,
  STATUS_PROBE_HISTORY_MAX_HOURS,
  STATUS_PROBE_HISTORY_RETENTION_HOURS,
  STATUS_PROBE_WORKER_OFFLINE_MS,
  STORAGE_KEYS,
} from "@openvod/shared";
import type { StatusProbeResponse, StatusProbeSample, StatusProbeService } from "@openvod/contracts";
import type { StorageAdapter } from "@openvod/storage";

import type { SettingsSnapshot } from "./settings";

export type ProbeSample = StatusProbeSample;

export interface StatusProbeConfig {
  enabled: boolean;
  /** 探测间隔（秒），系统设置「探测设置」可调 */
  intervalSec: number;
  playbackBaseUrl: string;
  /** 只有 worker 执行方 + resident 轮询模式才探测 Worker；其余模式会拉起实例或不存在 Worker */
  workerSupported: boolean;
  storageConfigured: boolean;
}

export interface WorkerHeartbeat {
  last_seen: number;
  mode?: string;
}

export function buildStatusProbeConfig(snapshot: SettingsSnapshot): StatusProbeConfig {
  const workerSupported = snapshot.worker.executor === "worker" && snapshot.worker.mode === "resident";
  return {
    enabled: snapshot.statusProbe.enabled,
    intervalSec: snapshot.statusProbe.intervalSec,
    playbackBaseUrl: snapshot.playbackBaseUrl,
    workerSupported,
    storageConfigured: snapshot.storage.configured,
  };
}

export function clampHistoryHours(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return STATUS_PROBE_HISTORY_DEFAULT_HOURS;
  return Math.min(STATUS_PROBE_HISTORY_MAX_HOURS, Math.max(1, Math.floor(n)));
}

export function hourKeyOf(at: number): string {
  return new Date(at).toISOString().slice(0, 13);
}

export function hourKeyToMs(hourKey: string): number | null {
  const ms = Date.parse(`${hourKey}:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

// ---- 探测：分发端 fetch /healthz ----

export interface ProbeOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

export async function probeDelivery(
  baseUrl: string,
  opts: ProbeOptions = {},
): Promise<ProbeSample> {
  const now = opts.now ?? (() => Date.now());
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5000;
  const at = now();
  const base = baseUrl.trim().replace(/\/+$/, "");
  if (!base || !/^https?:\/\//i.test(base)) {
    return { at, ok: false, latency_ms: null, error: "not_configured" };
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  timeout.unref?.();
  const started = now();
  try {
    const res = await fetchImpl(`${base}/healthz`, {
      method: "GET",
      headers: { accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    const latency = Math.max(0, now() - started);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      return { at, ok: false, latency_ms: latency, error: "http_error" };
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      return { at, ok: false, latency_ms: latency, error: "invalid_response" };
    }
    const ok =
      typeof body === "object" &&
      body !== null &&
      (body as Record<string, unknown>).status === "ok" &&
      (body as Record<string, unknown>).app === "delivery";
    return { at, ok, latency_ms: latency, error: ok ? null : "invalid_response" };
  } catch (e) {
    const latency = Math.max(0, now() - started);
    const name = (e as { name?: string })?.name;
    const aborted = controller.signal.aborted || name === "AbortError" || name === "TimeoutError";
    return { at, ok: false, latency_ms: latency, error: aborted ? "timeout" : "unreachable" };
  } finally {
    clearTimeout(timeout);
  }
}

// ---- 探测：常驻 Worker 心跳（S3 对象） ----

export function parseWorkerHeartbeat(raw: Uint8Array | string): WorkerHeartbeat | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    const data = JSON.parse(text) as { last_seen?: unknown; mode?: unknown };
    if (typeof data?.last_seen !== "number" || !Number.isFinite(data.last_seen)) return null;
    return { last_seen: data.last_seen, mode: typeof data.mode === "string" ? data.mode : undefined };
  } catch {
    return null;
  }
}

export async function readWorkerHeartbeat(storage: StorageAdapter): Promise<WorkerHeartbeat | null> {
  try {
    return parseWorkerHeartbeat(await storage.get(STORAGE_KEYS.statusWorkerHeartbeat));
  } catch {
    return null;
  }
}

export function evaluateWorkerHeartbeat(
  heartbeat: WorkerHeartbeat | null,
  now: number,
  offlineMs = STATUS_PROBE_WORKER_OFFLINE_MS,
): { status: "ok" | "down" | "unknown"; error: string | null } {
  if (!heartbeat) return { status: "unknown", error: "no_heartbeat" };
  if (now - heartbeat.last_seen > offlineMs) return { status: "down", error: "stale" };
  return { status: "ok", error: null };
}

// ---- S3 历史样本（按小时分桶） ----

function isProbeSample(v: unknown): v is ProbeSample {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return (
    typeof s.at === "number" &&
    Number.isFinite(s.at) &&
    typeof s.ok === "boolean" &&
    (s.latency_ms === null || (typeof s.latency_ms === "number" && Number.isFinite(s.latency_ms))) &&
    (s.error === null || typeof s.error === "string")
  );
}

export async function readHourSamples(
  storage: StorageAdapter,
  service: StatusProbeService,
  hourKey: string,
): Promise<ProbeSample[]> {
  try {
    const raw = await storage.get(STORAGE_KEYS.statusProbeHour(service, hourKey));
    const text = new TextDecoder().decode(raw);
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(isProbeSample) : [];
  } catch {
    return [];
  }
}

// 单进程内串行化追加，避免探测循环与手动探测并发覆盖同小时对象
let appendChain: Promise<unknown> = Promise.resolve();

export function appendProbeSample(
  storage: StorageAdapter,
  service: StatusProbeService,
  sample: ProbeSample,
): Promise<void> {
  const task = appendChain.then(async () => {
    const hourKey = hourKeyOf(sample.at);
    const samples = await readHourSamples(storage, service, hourKey);
    samples.push(sample);
    // 单小时样本上限（默认 30s 一条 = 120 条；留余量给手动探测）
    if (samples.length > 2000) samples.splice(0, samples.length - 2000);
    await storage.put(
      STORAGE_KEYS.statusProbeHour(service, hourKey),
      JSON.stringify(samples),
      "application/json",
    );
  });
  appendChain = task.catch(() => {});
  return task;
}

export async function readProbeHistory(
  storage: StorageAdapter,
  service: StatusProbeService,
  hours: number,
  now: number,
): Promise<ProbeSample[]> {
  const currentHour = Math.floor(now / 3_600_000) * 3_600_000;
  const startHour = Math.floor((now - hours * 3_600_000) / 3_600_000) * 3_600_000;
  const keys: string[] = [];
  for (let t = currentHour; t >= startHour; t -= 3_600_000) keys.push(hourKeyOf(t));
  const chunks = await Promise.all(keys.map((key) => readHourSamples(storage, service, key)));
  const cutoff = now - hours * 3_600_000;
  return chunks
    .flat()
    .filter((s) => s.at >= cutoff && s.at <= now + 60_000)
    .sort((a, b) => a.at - b.at);
}

/** 清理超过保留期的小时对象（启动 / 每日探活顺带执行；失败忽略） */
export async function cleanupProbeHistory(
  storage: StorageAdapter,
  now: number,
  retentionHours = STATUS_PROBE_HISTORY_RETENTION_HOURS,
): Promise<number> {
  const cutoff = now - retentionHours * 3_600_000;
  const keys = await storage.list("status/probe/").catch(() => []);
  let removed = 0;
  await Promise.all(
    keys.map(async (key) => {
      const match = /status\/probe\/(delivery|worker)\/([^/]+)\.json$/.exec(key);
      if (!match) return;
      const ms = hourKeyToMs(match[2]);
      if (ms === null || ms >= cutoff) return;
      try {
        await storage.delete(key);
        removed += 1;
      } catch {
        // 忽略单个删除失败
      }
    }),
  );
  return removed;
}

// ---- 单轮探测与视图 ----

export interface ProbeOnceDeps {
  storage: StorageAdapter;
  config: StatusProbeConfig;
  now?: () => number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onError?: (error: Error) => void;
}

export interface ProbeOnceResult {
  delivery: ProbeSample;
  worker: ProbeSample | null;
}

export async function runProbeOnce(deps: ProbeOnceDeps): Promise<ProbeOnceResult | null> {
  if (!deps.config.enabled) return null;
  const now = deps.now ?? (() => Date.now());
  const delivery = await probeDelivery(deps.config.playbackBaseUrl, {
    fetchImpl: deps.fetchImpl,
    timeoutMs: deps.timeoutMs,
    now,
  });
  await appendProbeSample(deps.storage, "delivery", delivery).catch((e) => deps.onError?.(e as Error));

  let worker: ProbeSample | null = null;
  if (deps.config.workerSupported) {
    const at = now();
    const heartbeat = await readWorkerHeartbeat(deps.storage);
    const result = evaluateWorkerHeartbeat(heartbeat, at);
    worker = { at, ok: result.status === "ok", latency_ms: null, error: result.error };
    await appendProbeSample(deps.storage, "worker", worker).catch((e) => deps.onError?.(e as Error));
  }
  return { delivery, worker };
}

export interface StatusProbeViewDeps {
  config: StatusProbeConfig;
  storage: StorageAdapter | null;
  now?: () => number;
  hours?: number;
}

export async function buildStatusProbeView(
  deps: StatusProbeViewDeps,
): Promise<StatusProbeResponse> {
  const now = (deps.now ?? (() => Date.now()))();
  const hours = clampHistoryHours(deps.hours ?? STATUS_PROBE_HISTORY_DEFAULT_HOURS);
  const { config, storage } = deps;

  let deliveryHistory: ProbeSample[] = [];
  let workerHistory: ProbeSample[] = [];
  if (config.enabled && storage) {
    const [d, w] = await Promise.all([
      readProbeHistory(storage, "delivery", hours, now),
      config.workerSupported ? readProbeHistory(storage, "worker", hours, now) : Promise.resolve([]),
    ]);
    deliveryHistory = d;
    workerHistory = w;
  }

  const lastDelivery = deliveryHistory.at(-1);
  const delivery = lastDelivery
    ? {
        status: lastDelivery.ok ? ("ok" as const) : ("down" as const),
        checked_at: lastDelivery.at,
        latency_ms: lastDelivery.latency_ms,
        error: lastDelivery.error,
      }
    : { status: "unknown" as const, checked_at: null, latency_ms: null, error: null };

  let worker: StatusProbeResponse["worker"];
  if (!config.workerSupported) {
    worker = { status: "unsupported", supported: false, checked_at: null, latency_ms: null, error: null, last_seen_at: null };
  } else if (!config.enabled) {
    worker = { status: "unknown", supported: true, checked_at: null, latency_ms: null, error: null, last_seen_at: null };
  } else {
    const heartbeat = storage ? await readWorkerHeartbeat(storage) : null;
    const evaluated = evaluateWorkerHeartbeat(heartbeat, now);
    worker = {
      status: evaluated.status,
      supported: true,
      checked_at: now,
      latency_ms: null,
      error: evaluated.error,
      last_seen_at: heartbeat?.last_seen ?? null,
    };
  }

  return {
    enabled: config.enabled,
    interval_sec: config.intervalSec,
    delivery,
    worker,
    history: { delivery: deliveryHistory, worker: workerHistory },
  };
}
