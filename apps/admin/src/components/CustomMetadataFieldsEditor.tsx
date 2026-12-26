"use client";

// 独立自定义元数据（key → value）行编辑器：音视频通用，单条与批量弹窗共用。
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { Button, Input } from "antd";
import {
  MEDIA_CUSTOM_METADATA_KEY_MAX,
  MEDIA_CUSTOM_METADATA_MAX_ENTRIES,
  MEDIA_CUSTOM_METADATA_VALUE_MAX,
} from "@openvod/shared";
import {
  emptyCustomMetadataRow,
  type CustomMetadataFieldRow,
} from "@/lib/custom-metadata-fields";

export function CustomMetadataFieldsEditor({
  rows,
  onChange,
}: {
  rows: CustomMetadataFieldRow[];
  onChange: (rows: CustomMetadataFieldRow[]) => void;
}) {
  const update = (index: number, patch: Partial<CustomMetadataFieldRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  };
  const remove = (index: number) => {
    const next = rows.filter((_, i) => i !== index);
    onChange(next.length ? next : [emptyCustomMetadataRow()]);
  };

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {rows.map((row, index) => (
        <div key={index} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Input
            placeholder="键"
            value={row.key}
            maxLength={MEDIA_CUSTOM_METADATA_KEY_MAX}
            onChange={(e) => update(index, { key: e.target.value })}
            style={{ width: "38%" }}
          />
          <Input
            placeholder="值"
            value={row.value}
            maxLength={MEDIA_CUSTOM_METADATA_VALUE_MAX}
            onChange={(e) => update(index, { value: e.target.value })}
            style={{ flex: 1 }}
          />
          <Button
            type="text"
            danger
            icon={<DeleteOutlined />}
            onClick={() => remove(index)}
            aria-label="删除键值"
          />
        </div>
      ))}
      <div>
        <Button
          type="dashed"
          icon={<PlusOutlined />}
          onClick={() => onChange([...rows, emptyCustomMetadataRow()])}
          disabled={rows.length >= MEDIA_CUSTOM_METADATA_MAX_ENTRIES}
        >
          添加键值
        </Button>
      </div>
    </div>
  );
}
