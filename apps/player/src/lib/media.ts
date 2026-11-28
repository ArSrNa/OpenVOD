import type { MediaListItem } from "openvod-jssdk";

export type MediaFilter = "ALL" | "VIDEO" | "AUDIO";

/** 按媒资类型本地筛选：列表接口一次性返回全部 READY 媒资，音频 / 视频在页面内分流 */
export function filterByMediaType(
  items: readonly MediaListItem[] | null | undefined,
  filter: MediaFilter,
): MediaListItem[] {
  if (!items) return [];
  if (filter === "ALL") return [...items];
  return items.filter((item) => item.media_type === filter);
}
