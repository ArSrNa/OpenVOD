// 管理端状态探测循环（ADR-0031）：常驻管理端进程内按配置的间隔探测并写 S3。
// 开关 / 间隔由内存状态控制（启动 / 设置保存 / 概览页读取时同步），循环内不再查数据库；
// 关闭开关即停表，不再探测也不再写对象。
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

let active: ActiveProbe | null = null;
let token: symbol | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastCleanupAt = 0;

function stopLoop(): void {
  token = null;
  active = null;
  if (timer) clearTimeout(timer);
  timer = null;
}

async function tick(myToken: symbol): Promise<void> {
  const current = active;
  if (!current || token !== myToken) return;
  await runProbeOnce({
    storage: current.storage,
    config: current.config,
    onError: (e) => console.warn(`[status-probe] 写入探测样本失败：${e.message}`),
  }).catch((e) => console.warn(`[status-probe] 探测失败：${(e as Error).message}`));

  if (token !== myToken) return;
  const now = Date.now();
  if (now - lastCleanupAt >= CLEANUP_INTERVAL_MS) {
    lastCleanupAt = now;
    void cleanupProbeHistory(current.storage, now)
      .then((removed) => {
        if (removed > 0) console.log(`[status-probe] 已清理过期探测样本 ${removed} 个`);
      })
      .catch(() => {});
  }
  const delayMs = (active?.config.intervalSec ?? current.config.intervalSec) * 1000;
  timer = setTimeout(() => void tick(myToken), delayMs);
  timer.unref?.();
}

export function isStatusProbeRunning(): boolean {
  return token !== null;
}

/** 按快照应用开关 / 配置：关闭时停表；开启时立即探一次，之后按固定间隔循环。 */
export async function applyStatusProbeConfig(
  snapshot: SettingsSnapshot,
  opts: { storage?: StorageAdapter | null } = {},
): Promise<void> {
  const config = buildStatusProbeConfig(snapshot);
  if (!config.enabled) {
    if (token) {
      stopLoop();
      console.log("[status-probe] 已关闭");
    }
    return;
  }
  if (!config.storageConfigured) {
    if (token) stopLoop();
    console.warn("[status-probe] 对象存储未配置，无法开启状态探测");
    return;
  }
  const storage = opts.storage ?? (await getStorage());
  if (token) {
    // 运行中刷新配置；间隔变化时立即重排下一轮定时器（正在探测中的话在 tick 末尾用新间隔）
    const oldInterval = active?.config.intervalSec;
    active = { config, storage };
    if (timer && oldInterval !== config.intervalSec) {
      clearTimeout(timer);
      const myToken = token;
      timer = setTimeout(() => void tick(myToken), config.intervalSec * 1000);
      timer.unref?.();
    }
    return;
  }
  const myToken = Symbol("status-probe");
  token = myToken;
  active = { config, storage };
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
  lastCleanupAt = 0;
}
