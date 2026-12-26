// 独立自定义元数据编辑器的行转换纯函数（key → value；音视频通用）
import {
  MEDIA_CUSTOM_METADATA_KEY_MAX,
  MEDIA_CUSTOM_METADATA_MAX_ENTRIES,
  MEDIA_CUSTOM_METADATA_VALUE_MAX,
} from "@openvod/shared";

export interface CustomMetadataFieldRow {
  key: string;
  value: string;
}

export function emptyCustomMetadataRow(): CustomMetadataFieldRow {
  return { key: "", value: "" };
}

/** 现有 key-value → 编辑行；空对象时保留一行空输入 */
export function rowsFromCustomMetadata(
  map: Record<string, string> | null | undefined,
): CustomMetadataFieldRow[] {
  const rows = Object.entries(map ?? {}).map(([key, value]) => ({ key, value }));
  return rows.length ? rows : [emptyCustomMetadataRow()];
}

/** 编辑行 → key-value 对象：完全空白行忽略；空键 / 重复键 / 超长 / 超数量报错 */
export function rowsToCustomMetadata(
  rows: readonly CustomMetadataFieldRow[],
): { ok: true; data: Record<string, string> } | { ok: false; message: string } {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const key = row.key.trim();
    if (!key && !row.value.trim()) continue;
    if (!key) return { ok: false, message: "自定义元数据的键不能为空" };
    if (key.length > MEDIA_CUSTOM_METADATA_KEY_MAX) {
      return { ok: false, message: `单个键最多 ${MEDIA_CUSTOM_METADATA_KEY_MAX} 个字符` };
    }
    if (row.value.length > MEDIA_CUSTOM_METADATA_VALUE_MAX) {
      return { ok: false, message: `单个值最多 ${MEDIA_CUSTOM_METADATA_VALUE_MAX} 个字符` };
    }
    if (key in out) return { ok: false, message: `自定义元数据的键重复：${key}` };
    out[key] = row.value;
  }
  if (Object.keys(out).length > MEDIA_CUSTOM_METADATA_MAX_ENTRIES) {
    return { ok: false, message: `自定义元数据最多 ${MEDIA_CUSTOM_METADATA_MAX_ENTRIES} 项` };
  }
  return { ok: true, data: out };
}
