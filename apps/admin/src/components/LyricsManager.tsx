"use client";

// TTML 歌词轨管理抽屉（ADR-0024）：与字幕分开，多轨按独立 ID，播放器侧由 AMLL 渲染逐字歌词。
import { DeleteOutlined, EditOutlined, PlusOutlined, ReloadOutlined, UploadOutlined } from "@ant-design/icons";
import { App, Button, Drawer, Empty, Input, Modal, Space, Switch, Table, Tag, Typography, Upload } from "antd";
import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";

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
    setCreateOpen(true);
  };

  const upload = async (file: File) => {
    if (!mediaId) return false;
    setSaving(true);
    try {
      const res = await fetch(
        `/api/admin/media/${mediaId}/lyrics?label=${encodeURIComponent(label || file.name)}&is_default=${isDefault}`,
        { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: await file.arrayBuffer() },
      );
      if (!res.ok) throw new Error(await parseError(res));
      message.success("歌词轨已创建");
      setCreateOpen(false);
      await load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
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
      width: 120,
      render: (_, row) => (
        <Space size={0}>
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
      onClose={onClose}
      destroyOnHidden
      extra={<Button icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button>}
    >
      <Space direction="vertical" style={{ width: "100%" }} size={12}>
        <Typography.Text type="secondary">TTML 歌词由播放器侧 AMLL 渲染逐字效果；此处仅管理歌词文件与轨道。</Typography.Text>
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
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden
      >
        <Upload.Dragger
          accept=".ttml,application/ttml+xml,application/xml,text/xml"
          multiple={false}
          showUploadList={false}
          disabled={saving}
          beforeUpload={(file) => void upload(file as File)}
        >
          <p className="ant-upload-drag-icon"><UploadOutlined /></p>
          <p className="ant-upload-text">点击或拖拽 TTML 文件到此区域上传</p>
        </Upload.Dragger>
      </Modal>
    </Drawer>
  );
}
