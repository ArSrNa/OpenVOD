"use client";

// TTML 歌词轨管理抽屉（ADR-0024）：与字幕分开，多轨按独立 ID，播放器与预览都由 am-lyrics 渲染逐字歌词。
import {
  DeleteOutlined,
  EditOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  ReloadOutlined,
  UploadOutlined,
} from "@ant-design/icons";
import { App, Button, Drawer, Empty, Input, Modal, Progress, Space, Switch, Table, Tag, Typography, Upload } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";

import { LYRICS_MAX_BYTES } from "@openvod/shared";
import { formatSize } from "@/lib/format";
import { adaptTtmlTranslations } from "@/lib/lyrics-ttml";
import { AmLyricsPreview } from "./AmLyricsPreview";

interface LyricsTrack {
  id: string;
  label: string;
  is_default: boolean;
  status: string;
  bytes: number;
  content_version: number;
  storage_key: string;
  storage_ok: boolean | null;
  created_at: string;
  updated_at: string;
}

function parseError(res: Response): Promise<string> {
  return res.text().then((t) => t.slice(0, 300));
}

export function LyricsManager({ mediaId, mediaTitle, onClose }: { mediaId: string | null; mediaTitle: string | null; onClose: () => void }) {
  const { message, modal } = App.useApp();
  const [items, setItems] = useState<LyricsTrack[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<LyricsTrack | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [label, setLabel] = useState("");
  const [isDefault, setIsDefault] = useState(false);
  const [saving, setSaving] = useState(false);

  // 上传进度（fetch 没有上传进度事件，这里单独用 XHR）：finalizing = 字节发完、等服务端落库
  const [uploading, setUploading] = useState<{
    name: string;
    size: number;
    percent: number;
    finalizing: boolean;
  } | null>(null);

  // 预览：原片音频 + 该轨 TTML（逐字），连点不同轨道时只采用最后一次请求的结果
  const [preview, setPreview] = useState<LyricsTrack | null>(null);
  const [previewTtml, setPreviewTtml] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeq = useRef(0);

  const load = useCallback(async () => {
    if (!mediaId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/admin/media/${mediaId}/lyrics`, { cache: "no-store" });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { items: LyricsTrack[] };
      setItems(data.items ?? []);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [mediaId, message]);

  useEffect(() => {
    if (mediaId) void load();
  }, [mediaId, load]);

  const openCreate = () => {
    setEditing(null);
    setLabel("");
    setIsDefault(items.length === 0);
    setUploading(null);
    setCreateOpen(true);
  };

  const upload = (file: File) => {
    if (!mediaId) return false;
    if (!file.name.toLowerCase().endsWith(".ttml")) {
      message.error("仅接受 .ttml 格式的歌词文件");
      return false;
    }
    if (file.size > LYRICS_MAX_BYTES) {
      message.error(`歌词文件超过 ${formatSize(LYRICS_MAX_BYTES)} 上限（当前 ${formatSize(file.size)}）`);
      return false;
    }
    setUploading({ name: file.name, size: file.size, percent: 0, finalizing: false });
    const defaultLabel = file.name.replace(/\.[^.]+$/, "").slice(0, 64) || file.name.slice(0, 64);

    // 字节发送进度只有 XHR 能拿到；fetch 只在响应到达时回调一次
    const xhr = new XMLHttpRequest();
    xhr.open(
      "POST",
      `/api/admin/media/${mediaId}/lyrics?label=${encodeURIComponent(label || defaultLabel)}&is_default=${isDefault}&filename=${encodeURIComponent(file.name)}`,
    );
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.min(100, Math.round((event.loaded / event.total) * 100));
      setUploading((prev) => (prev ? { ...prev, percent } : prev));
    };
    // 字节发完 ≠ 创建成功：服务端还要校验 TTML、写对象存储、落库
    xhr.upload.onload = () =>
      setUploading((prev) => (prev ? { ...prev, percent: 100, finalizing: true } : prev));
    xhr.onload = () => {
      setUploading(null);
      if (xhr.status >= 200 && xhr.status < 300) {
        message.success("歌词轨已创建");
        setCreateOpen(false);
        void load();
        return;
      }
      let detail = `上传失败（HTTP ${xhr.status}）`;
      try {
        const body = JSON.parse(xhr.responseText) as { error?: { message?: string } };
        detail = body.error?.message ?? detail;
      } catch {
        // 非 JSON 响应（网关错误页等）保留状态码提示
      }
      message.error(detail);
    };
    xhr.onerror = () => {
      setUploading(null);
      message.error("上传失败：网络异常");
    };
    xhr.onabort = () => setUploading(null);
    xhr.send(file);
    return false;
  };

  const saveMeta = async () => {
    if (!mediaId || !editing) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/admin/media/${mediaId}/lyrics/${editing.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label, is_default: isDefault }),
      });
      if (!res.ok) throw new Error(await parseError(res));
      message.success("已保存");
      setEditing(null);
      await load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = (track: LyricsTrack) => {
    if (!mediaId) return;
    modal.confirm({
      title: `删除歌词轨「${track.label}」？`,
      okButtonProps: { danger: true },
      onOk: async () => {
        try {
          const res = await fetch(`/api/admin/media/${mediaId}/lyrics/${track.id}`, { method: "DELETE" });
          if (!res.ok) throw new Error(await parseError(res));
          message.success("已删除");
          await load();
        } catch (e) {
          message.error((e as Error).message);
        }
      },
    });
  };

  const openPreview = async (track: LyricsTrack) => {
    if (!mediaId) return;
    const seq = (previewSeq.current += 1);
    setPreview(track);
    setPreviewTtml(null);
    setPreviewError(null);
    try {
      const res = await fetch(`/api/admin/media/${mediaId}/lyrics/${track.id}/content`, { cache: "no-store" });
      if (!res.ok) throw new Error(await parseError(res));
      const raw = await res.text();
      if (previewSeq.current === seq) setPreviewTtml(adaptTtmlTranslations(raw));
    } catch (e) {
      if (previewSeq.current === seq) setPreviewError((e as Error).message);
    }
  };

  const columns: ColumnsType<LyricsTrack> = [
    { title: "展示名", dataIndex: "label", ellipsis: true },
    {
      title: "默认",
      dataIndex: "is_default",
      width: 70,
      render: (v: boolean) => (v ? <Tag color="blue">默认</Tag> : "—"),
    },
    { title: "版本", dataIndex: "content_version", width: 70 },
    { title: "大小", dataIndex: "bytes", width: 90, render: (v: number) => `${(v / 1024).toFixed(1)} KB` },
    {
      title: "存储",
      dataIndex: "storage_ok",
      width: 80,
      render: (v: boolean | null) => (v === true ? "正常" : v === false ? "缺失" : "—"),
    },
    {
      title: "操作",
      key: "actions",
      width: 170,
      render: (_, row) => (
        <Space size={0}>
          <Button
            type="text"
            size="small"
            icon={<PlayCircleOutlined />}
            disabled={row.storage_ok === false}
            onClick={() => void openPreview(row)}
          />
          <Button type="text" size="small" icon={<EditOutlined />} onClick={() => { setEditing(row); setLabel(row.label); setIsDefault(row.is_default); }} />
          <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => remove(row)} />
        </Space>
      ),
    },
  ];

  return (
    <Drawer
      open={!!mediaId}
      title={`歌词管理：${mediaTitle ?? ""}`}
      width={720}
      // 上传中不关闭抽屉：避免 XHR 回调落在已卸载组件上，也避免误以为上传完成
      onClose={() => {
        if (!uploading) onClose();
      }}
      maskClosable={!uploading}
      destroyOnHidden
      extra={<Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Typography.Text type="secondary">TTML 歌词由 am-lyrics 渲染逐字效果（播放页与「预览」一致）；此处管理歌词文件与轨道。</Typography.Text>
        <Space wrap>
          <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>新增歌词轨</Button>
        </Space>
        {items.length ? (
          <Table rowKey="id" columns={columns} dataSource={items} pagination={false} loading={loading} size="small" />
        ) : (
          <Empty description="暂无歌词轨" />
        )}
      </Space>

      <Modal
        open={!!editing}
        title={editing ? "编辑歌词轨" : "新增歌词轨"}
        okText="保存"
        onOk={() => void saveMeta()}
        confirmLoading={saving}
        onCancel={() => setEditing(null)}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: "100%" }}>
          <Input placeholder="展示名" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={64} />
          <Space>
            <Switch checked={isDefault} onChange={setIsDefault} /> 设为默认
          </Space>
        </Space>
      </Modal>

      <Modal
        open={createOpen}
        title="上传 TTML 歌词"
        footer={null}
        // 上传中不允许关闭：XHR 还没结束，关掉只会留下半截状态
        onCancel={() => {
          if (!uploading) setCreateOpen(false);
        }}
        maskClosable={!uploading}
        closable={!uploading}
        destroyOnHidden
      >
        <Upload.Dragger
          accept=".ttml,application/ttml+xml"
          multiple={false}
          showUploadList={false}
          disabled={!!uploading}
          beforeUpload={(file) => {
            upload(file as File);
            return false; // 阻止 antd 自带上传，走自己的 XHR（需要进度）
          }}
        >
          <p className="ant-upload-drag-icon"><UploadOutlined /></p>
          <p className="ant-upload-text">点击或拖拽 .ttml 文件到此区域上传</p>
          <p className="ant-upload-hint">仅接受 TTML 格式，单文件最大 {formatSize(LYRICS_MAX_BYTES)}</p>
        </Upload.Dragger>

        {uploading ? (
          <div style={{ marginTop: 16 }}>
            <Typography.Text ellipsis style={{ display: "block", marginBottom: 4 }}>
              {uploading.name}（{formatSize(uploading.size)}）
            </Typography.Text>
            <Progress
              percent={uploading.percent}
              status="active"
              format={() => (uploading.finalizing ? "处理中…" : `${uploading.percent}%`)}
            />
          </div>
        ) : null}
      </Modal>

      {/* 歌词预览：原片音频 + 该轨 TTML（am-lyrics 逐字高亮，与播放页同一渲染器） */}
      <Modal
        open={!!preview}
        title={`歌词预览：${preview?.label ?? ""}`}
        width={820}
        footer={null}
        onCancel={() => setPreview(null)}
        destroyOnHidden
      >
        {preview && mediaId ? (
          <AmLyricsPreview
            src={`/api/admin/media/${mediaId}/original`}
            ttml={previewTtml}
            error={previewError}
          />
        ) : null}
      </Modal>
    </Drawer>
  );
}
