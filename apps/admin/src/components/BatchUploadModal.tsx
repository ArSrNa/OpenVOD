"use client";

// 批量上传弹窗：按选中媒资逐行展示 ID / 名称 / 上传框，拖入或点击上传框即上传到对应媒资。
// 视频页：封面、字幕；音频页：封面、TTML 歌词（仅接受 .ttml，ADR-0024 修订）。
import { CloudUploadOutlined } from "@ant-design/icons";
import {
  App,
  AutoComplete,
  Button,
  Modal,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

const COVER_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif"]);
const SUBTITLE_EXTS = new Set(["vtt", "srt", "lrc"]);
const LANG_OPTIONS = ["zh-CN", "zh-TW", "en-US", "ja-JP", "ko-KR"].map((value) => ({ value }));

export interface BatchUploadMedia {
  id: string;
  title: string | null;
  lyricsCount?: number;
}

export interface BatchUploadModalProps {
  open: boolean;
  mediaType: "VIDEO" | "AUDIO";
  items: BatchUploadMedia[];
  onClose: () => void;
  /** 本次弹窗期间有成功上传时，关闭时回调（父组件据此刷新列表） */
  onUploaded: () => void;
}

type UploadKind = "cover" | "subtitle" | "lyrics";
type RowUploadState = { state: "uploading" | "done" | "error"; message: string };

function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

function baseLabelOf(name: string): string {
  const base = name.replace(/\.[^.]+$/, "").trim();
  return (base || name).slice(0, 64);
}

async function responseError(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? `上传失败（HTTP ${res.status}）`;
}

export function BatchUploadModal({
  open,
  mediaType,
  items,
  onClose,
  onUploaded,
}: BatchUploadModalProps) {
  const router = useRouter();
  const { message } = App.useApp();
  const [activeTab, setActiveTab] = useState<UploadKind>("cover");
  const [statuses, setStatuses] = useState<Record<string, RowUploadState>>({});
  const [subtitleLang, setSubtitleLang] = useState("zh-CN");
  const changedRef = useRef(false);
  const uploadedLyricsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    setActiveTab("cover");
    setStatuses({});
    setSubtitleLang("zh-CN");
    changedRef.current = false;
    uploadedLyricsRef.current = new Set();
  }, [open]);

  const tabs = useMemo<Array<{ key: UploadKind; label: string }>>(() => {
    const base: Array<{ key: UploadKind; label: string }> = [{ key: "cover", label: "封面" }];
    if (mediaType === "AUDIO") base.push({ key: "lyrics", label: "TTML 歌词" });
    else base.push({ key: "subtitle", label: "字幕" });
    return base;
  }, [mediaType]);

  const setRowStatus = (kind: UploadKind, id: string, next: RowUploadState) => {
    setStatuses((prev) => ({ ...prev, [`${kind}:${id}`]: next }));
  };

  const uploadFile = async (kind: UploadKind, item: BatchUploadMedia, file: File) => {
    const key = `${kind}:${item.id}`;
    const ext = extOf(file.name);
    if (kind === "cover" && !COVER_EXTS.has(ext)) {
      message.error("封面仅支持 jpg / png / webp / gif / avif");
      return false;
    }
    if (kind === "subtitle" && !SUBTITLE_EXTS.has(ext)) {
      message.error("字幕仅支持 .vtt / .srt / .lrc");
      return false;
    }
    if (kind === "lyrics" && ext !== "ttml") {
      message.error("仅接受 .ttml 格式的歌词文件");
      return false;
    }
    if (kind === "subtitle" && !subtitleLang.trim()) {
      message.error("请先填写字幕语言（如 zh-CN）");
      return false;
    }

    setRowStatus(kind, item.id, { state: "uploading", message: `上传中：${file.name}` });
    try {
      let url: string;
      if (kind === "cover") {
        url = `/api/admin/media/${item.id}/cover?filename=${encodeURIComponent(file.name)}`;
      } else if (kind === "subtitle") {
        const params = new URLSearchParams({
          lang: subtitleLang.trim(),
          label: baseLabelOf(file.name),
          is_default: "false",
        });
        url = `/api/admin/media/${item.id}/subtitles?${params.toString()}`;
      } else {
        const isDefault =
          !uploadedLyricsRef.current.has(item.id) && (item.lyricsCount ?? 0) === 0;
        const params = new URLSearchParams({
          label: baseLabelOf(file.name),
          is_default: isDefault ? "true" : "false",
          filename: file.name,
        });
        url = `/api/admin/media/${item.id}/lyrics?${params.toString()}`;
      }
      const res = await fetch(url, {
        method: "POST",
        body: file,
        cache: "no-store",
        headers: { "Content-Type": "application/octet-stream" },
      });
      if (res.status === 401) {
        router.push("/login");
        throw new Error("登录已过期");
      }
      if (!res.ok) throw new Error(await responseError(res));
      if (kind === "lyrics") uploadedLyricsRef.current.add(item.id);
      changedRef.current = true;
      setRowStatus(kind, item.id, { state: "done", message: `已上传：${file.name}` });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "上传失败";
      setRowStatus(kind, item.id, { state: "error", message: msg });
      if (msg !== "登录已过期") message.error(`${item.title ?? item.id}：${msg}`);
    }
    return false;
  };

  const close = () => {
    if (changedRef.current) onUploaded();
    onClose();
  };

  const kind: UploadKind = activeTab;
  const accept =
    kind === "cover"
      ? "image/jpeg,image/png,image/webp,image/gif,image/avif"
      : kind === "subtitle"
        ? ".vtt,.srt,.lrc,text/vtt"
        : ".ttml,application/ttml+xml";
  const hint =
    kind === "cover"
      ? "拖入或点击图片上传封面（jpg / png / webp / gif / avif）"
      : kind === "subtitle"
        ? "拖入或点击 .vtt / .srt / .lrc 字幕文件（展示名取文件名）"
        : "拖入或点击 .ttml 歌词文件（仅接受 TTML，展示名取文件名）";

  const columns: ColumnsType<BatchUploadMedia> = [
    {
      title: "媒资 ID",
      dataIndex: "id",
      width: 150,
      render: (id: string) => (
        <Typography.Text code style={{ fontSize: 12 }}>
          {id}
        </Typography.Text>
      ),
    },
    {
      title: "名称",
      dataIndex: "title",
      width: 220,
      ellipsis: true,
      render: (title: string | null) => title ?? "—",
    },
    {
      title: kind === "cover" ? "上传封面" : kind === "subtitle" ? "上传字幕" : "上传歌词",
      key: "upload",
      render: (_, item) => {
        const status = statuses[`${kind}:${item.id}`];
        const busy = status?.state === "uploading";
        return (
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <Upload.Dragger
              accept={accept}
              multiple={false}
              showUploadList={false}
              disabled={busy}
              style={{ padding: 4 }}
              beforeUpload={(file) => uploadFile(kind, item, file as File)}
            >
              <p className="ant-upload-drag-icon" style={{ marginBottom: 4 }}>
                <CloudUploadOutlined style={{ fontSize: 20 }} />
              </p>
              <p className="ant-upload-text" style={{ marginBottom: 2, fontSize: 13 }}>
                {busy ? "上传中…" : hint}
              </p>
            </Upload.Dragger>
            {status ? (
              <Tag
                color={status.state === "done" ? "success" : status.state === "error" ? "error" : "processing"}
                style={{ width: "fit-content", marginInlineEnd: 0 }}
              >
                {status.message}
              </Tag>
            ) : null}
          </div>
        );
      },
    },
  ];

  return (
    <Modal
      open={open}
      title={`批量上传（已选 ${items.length} 个媒资）`}
      width={980}
      footer={<Button onClick={close}>关闭</Button>}
      onCancel={close}
      destroyOnHidden
    >
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as UploadKind)}
        items={tabs.map((t) => ({
          key: t.key,
          label: t.label,
          children: (
            <Space direction="vertical" style={{ width: "100%" }} size={12}>
              {t.key === "subtitle" ? (
                <Space>
                  <Typography.Text>字幕语言</Typography.Text>
                  <AutoComplete
                    options={LANG_OPTIONS}
                    value={subtitleLang}
                    onChange={(v) => setSubtitleLang(v)}
                    placeholder="zh-CN"
                    style={{ width: 180 }}
                    filterOption
                  />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    批量上传统一使用该语言；展示名取文件名
                  </Typography.Text>
                </Space>
              ) : null}
              <Table<BatchUploadMedia>
                rowKey="id"
                columns={columns}
                dataSource={items}
                size="small"
                pagination={false}
                scroll={{ y: 380 }}
                locale={{ emptyText: "未选择媒资" }}
              />
            </Space>
          ),
        }))}
      />
    </Modal>
  );
}
