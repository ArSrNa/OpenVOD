// 音频内嵌封面提取（ADR-0023 修订）：
// ID3 APIC（mp3）/ MP4 covr（m4a）/ Vorbis picture（flac、ogg）在 ffprobe 里都表现为
// `codec_type=video` 且 `disposition.attached_pic=1` 的流，用 ffmpeg 把它转成 JPEG 输出到 stdout。
// 只做「有没有 / 取出来」，写存储与回写 posterKey 由 probe.ts 负责（best-effort）。
import { execFile } from "node:child_process";

/** 封面输出上限：内嵌图通常 < 2MB，20MB 足够且防止异常文件吃内存 */
const MAX_COVER_BYTES = 20 * 1024 * 1024;
/** 单张封面提取超时（远程 URL 解码 + 转码，正常 1~3 秒） */
const EXTRACT_TIMEOUT_MS = 30_000;

interface StreamLike {
  codec_type?: string;
  disposition?: { attached_pic?: number };
}

/** ffprobe 原始输出里是否有内嵌封面（纯函数，便于单测） */
export function hasEmbeddedArtwork(raw: unknown): boolean {
  const streams = (raw as { streams?: unknown } | null)?.streams;
  if (!Array.isArray(streams)) return false;
  return streams.some((stream) => {
    const s = stream as StreamLike;
    return s?.codec_type === "video" && (s.disposition?.attached_pic ?? 0) === 1;
  });
}

function runFFmpeg(argv: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(
      "ffmpeg",
      argv,
      { encoding: "buffer", maxBuffer: MAX_COVER_BYTES, timeout: EXTRACT_TIMEOUT_MS },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout as unknown as Buffer);
      },
    );
  });
}

/**
 * 提取内嵌封面并统一转成 JPEG。
 * 没有封面 / ffmpeg 不可用 / 图片损坏 → 返回 null（调用方不因此失败）。
 */
export async function extractEmbeddedCover(input: string): Promise<Buffer | null> {
  try {
    const bytes = await runFFmpeg([
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      input,
      "-map",
      "0:v:0",
      "-frames:v",
      "1",
      "-c:v",
      "mjpeg",
      "-q:v",
      "3",
      "-f",
      "image2pipe",
      "pipe:1",
    ]);
    return bytes.length > 0 ? bytes : null;
  } catch {
    return null;
  }
}
