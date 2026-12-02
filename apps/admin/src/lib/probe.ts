// 元数据生成（spec.md §2.1「生成元数据」；intent.md「更多 → 生成元数据」）：
// ffprobe 探测 original → 原始输出落 `metadata/{id}/probe.json`（spec.md §1.3），
// 归一化摘要回写 `media.probe` + `media.duration_ms`。
// ffprobe 在管理端运行环境就地执行（s3 预签名 GET URL 供流，字节不经管理端内存）；
// 与 Worker 转码链路探测共用 @openvod/transcode 的 ffprobe 封装。
// 运行环境可用性判定（缺安装 / 动态库遮蔽 / 超时的原因区分）见 ./ffprobe-env。
// 2026-09-30：上传接口在上传完毕后自动调用（best-effort 降级不阻塞上传，见 ./probe-auto 与 tryGenerateMetadata）。
import { getDb } from "@openvod/db";
import { ffprobeJSON, summarizeProbe, type ProbeSummary } from "@openvod/transcode";
import { STORAGE_KEYS } from "@openvod/shared";
import { getStorage } from "./storage";
import { extractEmbeddedCover, hasEmbeddedArtwork } from "./cover-extract";
import { MediaError, assertMediaId, resolveOriginalKey } from "./media";
import { runAutoMetadata, type AutoMetadataOutcome } from "./probe-auto";
import { FFPROBE_HINT, probeFFprobeAvailability } from "./ffprobe-env";
import { dispatchMediaHookEvent, metadataEventExtra } from "./media-hook-events";

const db = getDb<any>();

async function requireFFprobe(): Promise<void> {
  const reason = await probeFFprobeAvailability();
  if (reason) {
    throw new MediaError("internal", `运行环境无法执行 ffprobe，无法生成元数据：${reason}（${FFPROBE_HINT}）`, 500);
  }
}

export interface GenerateMetadataResult {
  id: string;
  /** metadata/{id}/probe.json 相对键 */
  probeKey: string;
  /** 归一化摘要（同 media.probe 落库值） */
  summary: ProbeSummary;
}

/**
 * 为媒资生成系统元数据（幂等可重试：重复调用覆盖式更新 probe.json 与 DB 字段）：
 * 1. 校验媒资入库且 original 存在；
 * 2. ffprobe（s3 预签名 GET URL）；
 * 3. 原始输出写 `metadata/{id}/probe.json`，摘要回写 `media.probe` / `duration_ms`。
 */
export async function generateMetadata(id: string): Promise<GenerateMetadataResult> {
  assertMediaId(id);
  await requireFFprobe();
  const storage = await getStorage();
  const key = await resolveOriginalKey(id);
  if (!key) throw new MediaError("not_found", `媒资不存在或 original 缺失：${id}`, 404);
  if ((await storage.stat(key)) === null) {
    throw new MediaError("not_found", `original 对象不存在：${key}`, 404);
  }
  // 内嵌封面只处理音频，且用户已设置过封面时不覆盖
  const mediaRow = await db.media
    .findUnique({ where: { id }, select: { mediaType: true, posterKey: true } })
    .catch(() => null);

  // 供片输入：S3 预签名 GET URL（ffprobe 原生支持 http(s) 协议）
  let input: string;
  try {
    input = await storage.presignGet(key, 3600);
  } catch (e) {
    throw new MediaError("internal", `生成预签名下载 URL 失败：${(e as Error).message}`, 500);
  }

  let raw;
  try {
    raw = await ffprobeJSON(input);
  } catch (e) {
    const stderr = ((e as { stderr?: string }).stderr ?? (e as Error).message ?? "").slice(-300);
    throw new MediaError("bad_request", `ffprobe 探测失败（非媒体文件或已损坏）：${stderr}`, 400);
  }
  if (!raw.streams?.length && !raw.format) {
    throw new MediaError("bad_request", "ffprobe 未识别到任何媒体流", 400);
  }

  const summary = summarizeProbe(raw);
  const probeKey = STORAGE_KEYS.metadataProbe(id);
  try {
    await storage.put(probeKey, JSON.stringify(raw, null, 2), "application/json");
  } catch (e) {
    throw new MediaError("internal", `probe.json 写入失败：${(e as Error).message}`, 500);
  }

  try {
    await db.media.update({
      where: { id },
      data: { probe: summary, durationMs: summary.durationMs ?? null },
      select: { id: true },
    });
  } catch (e) {
    if ((e as { code?: string }).code === "P2025") {
      throw new MediaError("not_found", `媒资不存在或未入库：${id}`, 404);
    }
    throw new MediaError("internal", `元数据回写数据库失败：${(e as Error).message}`, 500);
  }

  // 音频内嵌封面（ID3 APIC / MP4 covr / FLAC picture）：best-effort，失败只告警
  if (mediaRow?.mediaType === "AUDIO" && !mediaRow.posterKey && hasEmbeddedArtwork(raw)) {
    try {
      const bytes = await extractEmbeddedCover(input);
      if (bytes) {
        const coverKey = STORAGE_KEYS.coverPoster(id, "jpg");
        await storage.put(coverKey, bytes, "image/jpeg");
        await db.media.update({ where: { id }, data: { posterKey: coverKey }, select: { id: true } });
      }
    } catch (e) {
      console.warn(`[probe] 音频内嵌封面提取失败（不影响元数据）：${id}`, e);
    }
  }

  return { id, probeKey, summary };
}

/**
 * 上传完毕后自动生成元数据（upload 接口调用，spec.md §2.1 2026-09-30）：
 * best-effort 包装 `generateMetadata` —— 失败只告警并返回 `generated:false`，**不阻塞上传成功**；
 * 用户可在列表「更多 → 生成元数据」手动重跑（幂等覆盖）。
 */
export async function tryGenerateMetadata(id: string): Promise<AutoMetadataOutcome> {
  const outcome = await runAutoMetadata(id, { generate: generateMetadata });
  if (outcome.generated && outcome.summary) {
    await dispatchMediaHookEvent(
      "media.metadata.ready",
      id,
      metadataEventExtra(outcome.probeKey ?? "", outcome.summary),
    ).catch((e) => console.error("[hooks] media.metadata.ready 派发失败:", (e as Error).message));
  }
  return outcome;
}
