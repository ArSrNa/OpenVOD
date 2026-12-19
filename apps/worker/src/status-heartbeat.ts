// 常驻 Worker 心跳（ADR-0031）：开关开启时覆盖写 S3 心跳对象，管理端据此判断 Worker 可达性。
// 仅 resident 模式启动；http / invoked 模式下探测请求会拉起实例，不写心跳也不被探测。
import { STATUS_PROBE_WORKER_HEARTBEAT_MS, STORAGE_KEYS } from "@openvod/shared";
import type { StorageAdapter } from "@openvod/storage";

export interface WorkerHeartbeatOptions {
  /** 存储适配器（随系统设置刷新时取最新值） */
  getStorage: () => StorageAdapter;
  /** 状态探测开关（关闭时不写对象） */
  isEnabled: () => Promise<boolean>;
  now?: () => number;
  intervalMs?: number;
  onError?: (error: Error) => void;
}

export interface WorkerHeartbeat {
  start(): void;
  stop(): void;
  /** 立即写一次（测试 / 手动触发）；返回是否真正写入 */
  beat(): Promise<boolean>;
}

export function createWorkerHeartbeat(opts: WorkerHeartbeatOptions): WorkerHeartbeat {
  const now = opts.now ?? (() => Date.now());
  const intervalMs = opts.intervalMs ?? STATUS_PROBE_WORKER_HEARTBEAT_MS;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;

  async function beat(): Promise<boolean> {
    if (inFlight) return false;
    inFlight = true;
    try {
      if (!(await opts.isEnabled())) return false;
      const payload = { last_seen: now(), mode: "resident" as const };
      await opts.getStorage().put(
        STORAGE_KEYS.statusWorkerHeartbeat,
        JSON.stringify(payload),
        "application/json",
      );
      return true;
    } catch (e) {
      opts.onError?.(e instanceof Error ? e : new Error(String(e)));
      return false;
    } finally {
      inFlight = false;
    }
  }

  function start(): void {
    if (timer) return;
    void beat();
    timer = setInterval(() => void beat(), intervalMs);
    // 不让心跳定时器阻止进程退出（主循环 / HTTP 服务退出时自然结束）
    timer.unref?.();
  }

  function stop(): void {
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, beat };
}
