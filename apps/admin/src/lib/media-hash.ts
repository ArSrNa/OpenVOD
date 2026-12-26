// 服务端内容哈希工具：从对象存储流式读取原始文件算 SHA-256（不整体进内存）。
// 与浏览器端 lib/sha256.ts 同口径（SHA-256 小写 hex）。
import { createHash } from "node:crypto";
import type { StorageAdapter } from "@openvod/storage";

export const CONTENT_HASH_PATTERN = /^[a-f0-9]{64}$/;

/** 归一化并校验客户端传入的 hash：缺失或形状非法均返回 null（由调用方决定报错或忽略） */
export function normalizeContentHash(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim().toLowerCase();
  if (!value) return null;
  if (!CONTENT_HASH_PATTERN.test(value)) return null;
  return value;
}

/** 流式读取存储对象计算 SHA-256 hex */
export async function hashStorageObject(storage: StorageAdapter, key: string): Promise<string> {
  const hash = createHash("sha256");
  const stream = await storage.getStream(key);
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  return hash.digest("hex");
}
