// 转码任务日志尾部存储（ADR-0031）：单任务一个 S3 对象覆盖写，不再写 transcode_jobs.log_tail。
// 日志是诊断数据、非事实源：对象结构固定为 { seq, tail, updated_at }，seq 单调递增供管理端增量轮询。
import { STORAGE_KEYS } from "@openvod/shared";
import type { StorageAdapter } from "@openvod/storage";

export interface StoredJobLog {
  seq: number;
  tail: string;
  updated_at: number;
}

/** 解析日志对象；损坏 / 字段不合法按「没有日志」处理 */
export function parseStoredJobLog(raw: Uint8Array | string): StoredJobLog | null {
  try {
    const text = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
    const data = JSON.parse(text) as { seq?: unknown; tail?: unknown; updated_at?: unknown };
    if (typeof data?.tail !== "string") return null;
    const seq = typeof data.seq === "number" && Number.isFinite(data.seq) ? Math.floor(data.seq) : 0;
    const updatedAt =
      typeof data.updated_at === "number" && Number.isFinite(data.updated_at) ? data.updated_at : 0;
    return { seq, tail: data.tail, updated_at: updatedAt };
  } catch {
    return null;
  }
}

export async function readJobLog(storage: StorageAdapter, jobId: string): Promise<StoredJobLog | null> {
  try {
    const raw = await storage.get(STORAGE_KEYS.jobLog(jobId));
    return parseStoredJobLog(raw);
  } catch {
    return null;
  }
}

export interface JobLogS3Writer {
  write(tail: string): Promise<number>;
}

/**
 * S3 日志尾部写入器：首次写入前读一次旧对象续上 seq（任务重试 / 重新认领后版本号仍单调，
 * 管理端的 after 游标不会被旧值卡住）；之后每次覆盖写递增。
 */
export function createStorageJobLogWriter(
  storage: StorageAdapter,
  jobId: string,
  opts: { now?: () => number } = {},
): JobLogS3Writer {
  const now = opts.now ?? (() => Date.now());
  let lastSeq = 0;
  let initialized = false;

  return {
    async write(tail: string): Promise<number> {
      if (!initialized) {
        const previous = await readJobLog(storage, jobId);
        lastSeq = previous?.seq ?? 0;
        initialized = true;
      }
      const at = now();
      const seq = Math.max(at, lastSeq + 1);
      const record: StoredJobLog = { seq, tail, updated_at: at };
      await storage.put(STORAGE_KEYS.jobLog(jobId), JSON.stringify(record), "application/json");
      lastSeq = seq;
      return seq;
    },
  };
}

/** 删除任务日志对象（任务删除 / 媒资级联时尽力清理，失败不影响主流程） */
export async function deleteJobLog(storage: StorageAdapter, jobId: string): Promise<void> {
  try {
    await storage.delete(STORAGE_KEYS.jobLog(jobId));
  } catch {
    // 对象不存在 / 存储抖动都按已清理处理；生命周期规则兜底
  }
}
