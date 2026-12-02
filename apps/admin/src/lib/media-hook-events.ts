// 媒资事件派发（ADR-0027 追加）：统一补媒资标题 / 类型 / 源对象键，路由只传事件特有字段。
import { getDb } from "@openvod/db";
import {
  buildMediaEventPayload,
  type MediaEventInput,
  type MediaLifecycleEventName,
} from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";
import type { ProbeSummary } from "@openvod/transcode";

type MediaEventExtra = Omit<
  MediaEventInput,
  "event" | "mediaId" | "title" | "mediaType" | "sourceKey" | "eventId" | "occurredAt"
>;

/**
 * 按媒资 ID 派发事件；媒资已不存在时只告警（删除类事件由调用方自己带快照）。
 * 调用方通常放在 Next `after()` 里，避免 Hook 拖慢响应。
 */
export async function dispatchMediaHookEvent(
  event: MediaLifecycleEventName,
  mediaId: string,
  extra: MediaEventExtra = {},
): Promise<void> {
  const db = getDb<any>();
  const media = await db.media
    .findUnique({
      where: { id: mediaId },
      select: { id: true, title: true, mediaType: true, sourceKey: true },
    })
    .catch(() => null);
  if (!media) {
    console.warn(`[hooks] ${event} 找不到媒资 ${mediaId}，跳过`);
    return;
  }
  await dispatchHookEvent(
    event,
    buildMediaEventPayload({
      event,
      mediaId: media.id,
      title: media.title,
      mediaType: media.mediaType,
      sourceKey: media.sourceKey,
      ...extra,
    }),
  );
}

/** ffprobe 摘要 → 元数据事件字段；只取摘要，不放完整 probe */
export function metadataEventExtra(
  probeKey: string,
  summary: ProbeSummary,
): Pick<MediaEventInput, "metadata"> {
  return {
    metadata: {
      probe_key: probeKey,
      container: summary.container,
      duration_ms: summary.durationMs,
      width: summary.video?.width ?? null,
      height: summary.video?.height ?? null,
      video_codec: summary.video?.codec ?? null,
    },
  };
}
