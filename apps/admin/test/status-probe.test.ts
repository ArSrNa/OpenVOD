import { describe, expect, test } from "bun:test";
import { STATUS_PROBE_WORKER_OFFLINE_MS, STORAGE_KEYS } from "@openvod/shared";
import { buildHistoryRows } from "../src/components/StatusProbePanel";
import type { StorageAdapter } from "@openvod/storage";
import {
  appendProbeSample,
  buildStatusProbeConfig,
  buildStatusProbeView,
  cleanupProbeHistory,
  evaluateWorkerHeartbeat,
  hourKeyOf,
  probeDelivery,
  readProbeHistory,
  readWorkerHeartbeat,
  runProbeOnce,
  type ProbeSample,
  type StatusProbeConfig,
} from "../src/lib/status-probe";
import type { SettingsSnapshot } from "../src/lib/settings";

class MemoryStorage {
  objects = new Map<string, string>();
  async put(key: string, data: string | Uint8Array): Promise<void> {
    this.objects.set(key, typeof data === "string" ? data : new TextDecoder().decode(data));
  }
  async get(key: string): Promise<Uint8Array> {
    const value = this.objects.get(key);
    if (value === undefined) throw new Error("NoSuchKey");
    return new TextEncoder().encode(value);
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix)).sort();
  }
  asAdapter(): StorageAdapter {
    return this as unknown as StorageAdapter;
  }
}

function snapshotOf(  overrides: {
  enabled?: boolean;
  intervalSec?: number;
  baseUrl?: string;
  executor?: "worker" | "admin";
  mode?: "resident" | "http" | "invoked";
  configured?: boolean;
} = {}): SettingsSnapshot {
  return {
    playbackBaseUrl: overrides.baseUrl ?? "https://delivery.example.com",
    worker: {
      pollIntervalMs: 2000,
      leaseMs: 60000,
      maxAttempts: 3,
      mode: overrides.mode ?? "resident",
      executor: overrides.executor ?? "worker",
    },
    statusProbe: { enabled: overrides.enabled ?? true, intervalSec: overrides.intervalSec ?? 30 },
    storage: { configured: overrides.configured ?? true },
  } as unknown as SettingsSnapshot;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("状态探测配置与开关", () => {
  test("worker 仅在 worker 执行方 + resident 模式支持探测", () => {
    expect(buildStatusProbeConfig(snapshotOf()).workerSupported).toBe(true);
    expect(buildStatusProbeConfig(snapshotOf({ mode: "http" })).workerSupported).toBe(false);
    expect(buildStatusProbeConfig(snapshotOf({ mode: "invoked" })).workerSupported).toBe(false);
    expect(buildStatusProbeConfig(snapshotOf({ executor: "admin" })).workerSupported).toBe(false);
    expect(buildStatusProbeConfig(snapshotOf({ enabled: false })).enabled).toBe(false);
    expect(buildStatusProbeConfig(snapshotOf({ intervalSec: 60 })).intervalSec).toBe(60);
  });
});

describe("分发端 fetch 探测", () => {
  test("健康响应返回 ok 与延迟", async () => {
    let clock = 100;
    const sample = await probeDelivery("https://delivery.example.com/", {
      fetchImpl: (async (url: string | URL | Request) => {
        expect(String(url)).toBe("https://delivery.example.com/healthz");
        clock = 137;
        return jsonResponse({ status: "ok", app: "delivery" });
      }) as unknown as typeof fetch,
      now: () => clock,
    });
    expect(sample.ok).toBe(true);
    expect(sample.latency_ms).toBe(37);
    expect(sample.error).toBeNull();
  });

  test("未配置地址 / HTTP 异常 / 内容不对 / 超时 / 连接失败", async () => {
    expect((await probeDelivery("")).error).toBe("not_configured");
    expect(
      (await probeDelivery("https://d.example.com", {
        fetchImpl: (async () => jsonResponse({}, 502)) as unknown as typeof fetch,
      })).error,
    ).toBe("http_error");
    expect(
      (await probeDelivery("https://d.example.com", {
        fetchImpl: (async () => jsonResponse({ status: "ok", app: "other" })) as unknown as typeof fetch,
      })).error,
    ).toBe("invalid_response");
    expect(
      (await probeDelivery("https://d.example.com", {
        fetchImpl: (async () => new Response("not json")) as unknown as typeof fetch,
      })).error,
    ).toBe("invalid_response");

    // 模拟超时：fetch 等待 abort 后 reject
    const abortingFetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      })) as unknown as typeof fetch;
    expect(
      (await probeDelivery("https://d.example.com", { fetchImpl: abortingFetch, timeoutMs: 1 })).error,
    ).toBe("timeout");

    expect(
      (await probeDelivery("https://d.example.com", {
        fetchImpl: (async () => {
          throw new Error("connect ECONNREFUSED");
        }) as unknown as typeof fetch,
      })).error,
    ).toBe("unreachable");
  });
});

describe("Worker 心跳读取与判定", () => {
  test("缺失 / 超时 / 正常", () => {
    expect(evaluateWorkerHeartbeat(null, 1000)).toEqual({ status: "unknown", error: "no_heartbeat" });
    expect(evaluateWorkerHeartbeat({ last_seen: 1000 }, 1000 + STATUS_PROBE_WORKER_OFFLINE_MS + 1)).toEqual({
      status: "down",
      error: "stale",
    });
    expect(evaluateWorkerHeartbeat({ last_seen: 1000 }, 1000 + STATUS_PROBE_WORKER_OFFLINE_MS)).toEqual({
      status: "ok",
      error: null,
    });
  });

  test("读取心跳对象并忽略损坏内容", async () => {
    const mem = new MemoryStorage();
    expect(await readWorkerHeartbeat(mem.asAdapter())).toBeNull();
    await mem.put(STORAGE_KEYS.statusWorkerHeartbeat, JSON.stringify({ last_seen: 42, mode: "resident" }));
    expect(await readWorkerHeartbeat(mem.asAdapter())).toEqual({ last_seen: 42, mode: "resident" });
    await mem.put(STORAGE_KEYS.statusWorkerHeartbeat, "{bad");
    expect(await readWorkerHeartbeat(mem.asAdapter())).toBeNull();
  });
});

describe("探测样本 S3 历史", () => {
  test("按小时分桶追加并按窗口读取", async () => {
    const mem = new MemoryStorage();
    const storage = mem.asAdapter();
    const now = Date.UTC(2026, 11, 19, 14, 10, 0);
    const samples: ProbeSample[] = [
      { at: now - 2 * 3_600_000, ok: true, latency_ms: 20, error: null },
      { at: now - 3_600_000, ok: false, latency_ms: 30, error: "http_error" },
      { at: now, ok: true, latency_ms: 15, error: null },
    ];
    for (const s of samples) await appendProbeSample(storage, "delivery", s);

    const history = await readProbeHistory(storage, "delivery", 24, now);
    expect(history).toEqual(samples);
    expect(mem.objects.has(STORAGE_KEYS.statusProbeHour("delivery", hourKeyOf(now)))).toBe(true);

    const recent = await readProbeHistory(storage, "delivery", 1, now);
    expect(recent.map((s) => s.at)).toEqual([now - 3_600_000, now]);
  });

  test("清理超过保留期的小时对象", async () => {
    const mem = new MemoryStorage();
    const storage = mem.asAdapter();
    const now = Date.UTC(2026, 11, 19, 14, 0, 0);
    const oldKey = STORAGE_KEYS.statusProbeHour("delivery", hourKeyOf(now - 8 * 24 * 3_600_000));
    const freshKey = STORAGE_KEYS.statusProbeHour("worker", hourKeyOf(now - 1 * 3_600_000));
    await mem.put(oldKey, "[]");
    await mem.put(freshKey, "[]");
    const removed = await cleanupProbeHistory(storage, now);
    expect(removed).toBe(1);
    expect(mem.objects.has(oldKey)).toBe(false);
    expect(mem.objects.has(freshKey)).toBe(true);
  });
});

describe("单轮探测与视图", () => {
  const baseConfig: StatusProbeConfig = {
    enabled: true,
    intervalSec: 45,
    playbackBaseUrl: "https://delivery.example.com",
    workerSupported: true,
    storageConfigured: true,
  };

  test("开关关闭不探测不写对象", async () => {
    const mem = new MemoryStorage();
    const result = await runProbeOnce({
      storage: mem.asAdapter(),
      config: { ...baseConfig, enabled: false },
    });
    expect(result).toBeNull();
    expect(mem.objects.size).toBe(0);
  });

  test("探分发端并记录 Worker 心跳样本；非 resident 不写 Worker 样本", async () => {
    const mem = new MemoryStorage();
    const storage = mem.asAdapter();
    const now = Date.UTC(2026, 11, 19, 14, 0, 0);
    await mem.put(STORAGE_KEYS.statusWorkerHeartbeat, JSON.stringify({ last_seen: now - 1000 }));

    const result = await runProbeOnce({
      storage,
      config: baseConfig,
      now: () => now,
      fetchImpl: (async () => jsonResponse({ status: "ok", app: "delivery" })) as unknown as typeof fetch,
    });
    expect(result?.delivery.ok).toBe(true);
    expect(result?.worker?.ok).toBe(true);

    const view = await buildStatusProbeView({ config: baseConfig, storage, now: () => now, hours: 24 });
    expect(view.enabled).toBe(true);
    expect(view.interval_sec).toBe(45);
    expect(view.delivery.status).toBe("ok");
    expect(view.worker.status).toBe("ok");
    expect(view.worker.last_seen_at).toBe(now - 1000);
    expect(view.history.delivery).toHaveLength(1);
    expect(view.history.worker).toHaveLength(1);

    // worker 不支持时不写 worker 样本
    const mem2 = new MemoryStorage();
    const result2 = await runProbeOnce({
      storage: mem2.asAdapter(),
      config: { ...baseConfig, workerSupported: false },
      now: () => now,
      fetchImpl: (async () => jsonResponse({ status: "ok", app: "delivery" })) as unknown as typeof fetch,
    });
    expect(result2?.worker).toBeNull();
    expect([...mem2.objects.keys()].every((k) => k.includes("/delivery/"))).toBe(true);
  });

  test("视图：未支持 Worker / 未开启 / 无样本", async () => {
    const mem = new MemoryStorage();
    const now = Date.UTC(2026, 11, 19, 14, 0, 0);

    const unsupported = await buildStatusProbeView({
      config: { ...baseConfig, workerSupported: false },
      storage: mem.asAdapter(),
      now: () => now,
    });
    expect(unsupported.worker.status).toBe("unsupported");
    expect(unsupported.worker.supported).toBe(false);
    expect(unsupported.delivery.status).toBe("unknown");

    const disabled = await buildStatusProbeView({
      config: { ...baseConfig, enabled: false },
      storage: mem.asAdapter(),
      now: () => now,
    });
    expect(disabled.enabled).toBe(false);
    expect(disabled.history.delivery).toEqual([]);
    expect(disabled.worker.status).toBe("unknown");
  });

  test("视图：Worker 心跳过期判定为 down", async () => {
    const mem = new MemoryStorage();
    const now = Date.UTC(2026, 11, 19, 14, 0, 0);
    await mem.put(
      STORAGE_KEYS.statusWorkerHeartbeat,
      JSON.stringify({ last_seen: now - STATUS_PROBE_WORKER_OFFLINE_MS - 1 }),
    );
    const view = await buildStatusProbeView({
      config: baseConfig,
      storage: mem.asAdapter(),
      now: () => now,
    });
    expect(view.worker.status).toBe("down");
    expect(view.worker.error).toBe("stale");
  });
});

describe("探测历史连续展示", () => {
  test("300s 间隔的 24 小时样本直接取最近 200 次铺满 4 行，无空槽", () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    const samples: ProbeSample[] = [];
    for (let ago = now - 24 * 3_600_000 + 300_000; ago <= now; ago += 300_000) {
      samples.push({ at: ago, ok: true, latency_ms: 20, error: null });
    }
    const rows = buildHistoryRows(samples, now);
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toHaveLength(50);
    expect(rows[0][0]?.at).toBe(now);
    expect(rows[0][1]?.at).toBe(now - 300_000);
    expect(rows[3][49]?.at).toBe(now - 199 * 300_000);
  });

  test("样本稀疏时只展示已有数据，按时间倒序连续排列", () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    const samples: ProbeSample[] = [
      { at: now - 25 * 3_600_000, ok: false, latency_ms: 1, error: "http_error" },
      { at: now - 86_400_000 + 60_000, ok: true, latency_ms: 15, error: null },
      { at: now - 3_600_000, ok: true, latency_ms: 15, error: null },
      { at: now - 1_000, ok: false, latency_ms: 20, error: "timeout" },
      { at: now, ok: true, latency_ms: 12, error: null },
    ];
    const rows = buildHistoryRows(samples, now);
    expect(rows).toHaveLength(1);
    expect(rows[0].map((s) => s.at)).toEqual([
      now,
      now - 1_000,
      now - 3_600_000,
      now - 86_400_000 + 60_000,
    ]);
    expect(buildHistoryRows([], now)).toEqual([]);
  });
});
