// 浏览器端文件 SHA-256：上传前计算内容哈希，服务端按它查重（相同内容跳过上传）。
// 分块读取（默认 4 MiB）喂给增量 Sha256，支持进度回调与取消信号。
import { Sha256 } from "./sha256";

export const FILE_HASH_CHUNK_BYTES = 4 * 1024 * 1024;

export interface FileHashOptions {
  onProgress?: (loadedBytes: number, pct: number) => void;
  signal?: AbortSignal;
}

export async function computeFileSha256(file: Blob, options: FileHashOptions = {}): Promise<string> {
  const hasher = new Sha256();
  const size = file.size;
  const chunkBytes = FILE_HASH_CHUNK_BYTES;
  for (let offset = 0; offset < size; offset += chunkBytes) {
    if (options.signal?.aborted) throw new Error("aborted");
    const end = Math.min(offset + chunkBytes, size);
    const buffer = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(buffer));
    options.onProgress?.(end, size > 0 ? Math.round((end / size) * 100) : 100);
  }
  if (size === 0) options.onProgress?.(0, 100);
  return hasher.digestHex();
}
