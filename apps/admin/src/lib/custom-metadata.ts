// 自定义元数据投影纯函数（spec.md §8.3 / ADR-0016）：把「分类 + 描述 + 标签」重算为
// `media.custom_data` 的稀疏投影（空项不出现），并保留白名单之外的扩展键；
// 独立自定义元数据（key-value）存放于 `custom_data.custom_metadata`，与三项互不混用。
// 不碰 DB / 存储，便于单测；落库与导出见 lib/media.ts（updateMediaMetadata）。
import {
  MEDIA_CUSTOM_KEYS,
  MEDIA_CUSTOM_METADATA_KEY,
  MEDIA_CUSTOM_METADATA_KEY_MAX,
  MEDIA_CUSTOM_METADATA_MAX_ENTRIES,
  MEDIA_CUSTOM_METADATA_VALUE_MAX,
  buildMediaCustomData,
  type MediaCustomCategory,
} from "@openvod/shared";

export interface MediaMetadataInput {
  /** 分类投影（含 name / path 快照）；null = 未分类 */
  category: MediaCustomCategory | null;
  description: string | null;
  tags: readonly string[];
}

/** 从 DB 行读取标签（Json 列，形如 `["a","b"]`）：非法形态按空数组处理，不放大脏数据 */
export function parseMediaTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.trim())
    .filter(Boolean);
}

/**
 * 合并既有 custom_data：白名单三键（category / description / tags）按输入重算，空项删除；
 * **其余扩展键原样保留**——v1 管理端虽无任意 JSON 的写入口，但历史 / 手工写入的键
 * 不应被一次元数据保存抹掉（spec.md §8.3）。
 */
export function mergeCustomData(
  existing: unknown,
  input: MediaMetadataInput,
): Record<string, unknown> {
  const base: Record<string, unknown> =
    existing !== null && typeof existing === "object" && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  for (const key of Object.values(MEDIA_CUSTOM_KEYS)) delete base[key];
  return { ...base, ...buildMediaCustomData(input) };
}

/** custom_data → `metadata/{id}/custom.json` 文本（导出配置，2 空格缩进便于人工查看） */
export function serializeCustomData(data: Record<string, unknown>): string {
  return JSON.stringify(data, null, 2);
}

// ---- 独立自定义元数据（key → value，音视频通用；与分类 / 描述 / 标签分开） ----

export class CustomMetadataError extends Error {}

/** 从 custom_data 读取独立自定义元数据：脏数据 / 非字符串值按忽略处理，不放大错误 */
export function parseMediaCustomMetadata(customData: unknown): Record<string, string> {
  if (customData === null || typeof customData !== "object" || Array.isArray(customData)) return {};
  const raw = (customData as Record<string, unknown>)[MEDIA_CUSTOM_METADATA_KEY];
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim();
    if (!key || typeof rawValue !== "string") continue;
    if (key.length > MEDIA_CUSTOM_METADATA_KEY_MAX) continue;
    if (rawValue.length > MEDIA_CUSTOM_METADATA_VALUE_MAX) continue;
    out[key] = rawValue;
  }
  return out;
}

/** 校验并归一化自定义元数据（键去首尾空白；空键 / 重复键 / 超长 / 超数量抛 CustomMetadataError） */
export function normalizeMediaCustomMetadata(
  input: Record<string, string> | null | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  const entries = Object.entries(input ?? {});
  for (const [rawKey, rawValue] of entries) {
    const key = rawKey.trim();
    if (!key) throw new CustomMetadataError("自定义元数据的键不能为空");
    if (key.length > MEDIA_CUSTOM_METADATA_KEY_MAX) {
      throw new CustomMetadataError(`单个键最多 ${MEDIA_CUSTOM_METADATA_KEY_MAX} 个字符`);
    }
    if (typeof rawValue !== "string") throw new CustomMetadataError(`「${key}」的值必须是字符串`);
    if (rawValue.length > MEDIA_CUSTOM_METADATA_VALUE_MAX) {
      throw new CustomMetadataError(`单个值最多 ${MEDIA_CUSTOM_METADATA_VALUE_MAX} 个字符`);
    }
    if (key in out) throw new CustomMetadataError(`自定义元数据的键重复：${key}`);
    out[key] = rawValue;
  }
  if (Object.keys(out).length > MEDIA_CUSTOM_METADATA_MAX_ENTRIES) {
    throw new CustomMetadataError(`自定义元数据最多 ${MEDIA_CUSTOM_METADATA_MAX_ENTRIES} 项`);
  }
  return out;
}

/** 把独立自定义元数据写回 custom_data（空对象 -> 删除该键，保持稀疏） */
export function withMediaCustomMetadata(
  customData: Record<string, unknown>,
  metadata: Record<string, string>,
): Record<string, unknown> {
  const next = { ...customData };
  if (Object.keys(metadata).length) next[MEDIA_CUSTOM_METADATA_KEY] = metadata;
  else delete next[MEDIA_CUSTOM_METADATA_KEY];
  return next;
}
