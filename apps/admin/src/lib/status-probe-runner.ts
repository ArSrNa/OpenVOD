// 管理端状态探测循环（ADR-0031）：常驻管理端进程内按配置的间隔探测并写 S3。
// 开关 / 间隔由内存状态控制（启动 / 设置保存 / 概览页读取时同步），循环内不再查数据库；
// 关闭开关即停表，不再探测也不再写对象。
// 状态挂在 globalThis 上：Next.js 各路由 / instrumentation 的模块实例各有一份，
// 不共享会出现同一个进程里多个探测循环并存（改了间隔旧循环还在按旧间隔探测）。
import type { StorageAdapter } from "@openvod/storage";

import { getSettingsSnapshot, type SettingsSnapshot } from "./settings";
import {
  buildStatusProbeConfig,
  cleanupProbeHistory,
  runProbeOnce,
  type StatusProbeConfig,
} from "./status-probe";
import { getStorage } from "./storage";

const CLEANUP_INTERVAL_MS = 3_600_000;

interface ActiveProbe {
  config: StatusProbeConfig;
  storage: StorageAdapter;
}

interface RunnerState {
  active: ActiveProbe | null;
  token: symbol | null;
  timer: ReturnType<typeof setTimeout> | null;
  lastCleanupAt: number;
}

const RUNNER_KEY = Symbol.for("openvod.statusProbeRunner");
const globalStore = globalThis as unknown as Record<symbol, RunnerState | undefined>;
const state: RunnerState = (globalStore[RUNNER_KEY] ??= {
  active: null,
  token: null,
  timer: null,
  lastCleanupAt: 0,
});

function stopLoop(): void {
  state.token = null;
  state.active = null;
  if (state.timer) clearTimeout(state.timer);
  state.timer = null;
}

async function tick(myToken: symbol): Promise<void> {
  state.timer = null;
  const current = state.active;
  if (!current || state.token !== myToken) return;
  await runProbeOnce({
    storage: current.storage,
    config: current.config,
    onError: (e) => console.warn(`[status-probe] 写入探测样本失败：${e.message}`),
  }).catch((e) => console.warn(`[status-probe] 探测失败：${(e as Error).message}`));

  if (state.token !== myToken) return;
  const now = Date.now();
  if (now - state.lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    state.lastCleanupAt = now;
    void cleanupProbeHistory(current.storage, now)
      .then((removed) => {
        if (removed > 0) console.log(`[status-probe] 已清理过期探测样本 ${removed} 个`);
      })
      .catch(() => {});
  }
  const delayMs = (state.active?.config.intervalSec ?? current.config.intervalSec) * 1000;
  state.timer = setTimeout(() => void tick(myToken), delayMs);
  state.timer.unref?.();
}

export function isStatusProbeRunning(): boolean {
  return state.token !== null;
}

/** 按快照应用开关 / 配置：关闭时停表；开启时立即探一次，之后按固定间隔循环。 */
export async function applyStatusProbeConfig(
  snapshot: SettingsSnapshot,
  opts: { storage?: StorageAdapter | null } = {},
): Promise<void> {
  const config = buildStatusProbeConfig(snapshot);
  if (!config.enabled) {
    if (state.token) {
      stopLoop();
      console.log("[status-probe] 已关闭");
    }
    return;
  }
  if (!config.storageConfigured) {
    if (state.token) stopLoop();
    console.warn("[status-probe] 对象存储未配置，无法开启状态探测");
    return;
  }
  const storage = opts.storage ?? (await getStorage());
  if (state.token) {
    // 运行中刷新配置；间隔变化时立即重排下一轮定时器（正在探测中的话在 tick 末尾用新间隔）
    const oldInterval = state.active?.config.intervalSec;
    state.active = { config, storage };
    if (state.timer && oldInterval !== config.intervalSec) {
      clearTimeout(state.timer);
      const myToken = state.token;
      state.timer = setTimeout(() => void tick(myToken), config.intervalSec * 1000);
      state.timer.unref?.();
    }
    return;
  }
  const myToken = Symbol("status-probe");
  state.token = myToken;
  state.active = { config, storage };
  console.log(`[status-probe] 已开启，每 ${config.intervalSec}s 探测一次`);
  void tick(myToken);
}

/** 从最新设置快照同步（启动 / 设置保存 / 状态页读取时调用） */
export async function syncStatusProbeRunner(): Promise<void> {
  const snapshot = await getSettingsSnapshot().catch(() => null);
  if (!snapshot) return;
  await applyStatusProbeConfig(snapshot);
}

/** 仅供测试重置模块状态 */
export function resetStatusProbeRunnerForTest(): void {
  stopLoop();
  state.lastCleanupAt = 0;
}
