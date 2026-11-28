"use client";

// 播放页（spec.md §11.4）：**播放器 SDK（openvod-jssdk）** 接入——
// getMedia 取详情（标题 / probe / custom / 字幕元信息）→ play 拿签名主清单 URL（handle）→ 播放器加载。
// 清晰度 = handle.templates（该媒资实际存在的模板产物）；切换 = handle.switchTemplate（复用会话换源）
// → 换源后保留播放进度（失败静默从头）；token 到期 / 播放器内 403 由 SDK 续签（监听 playback:refreshed 换源）。
import { ArrowLeftOutlined, ReloadOutlined } from "@ant-design/icons";
import {
  Alert,
  App,
  Button,
  Card,
  Descriptions,
  Flex,
  Select,
  Space,
  Spin,
  Tag,
  Typography,
} from "antd";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { LyricsStage } from "@/components/LyricsStage";
import { PlayerStage } from "@/components/PlayerStage";
import { PosterImage } from "@/components/PosterImage";
import {
  DeliveryError,
  parseCustomMetadata,
  templateLabel,
  type MediaDetail,
  type PlaybackHandle,
  type PlaybackLyric,
  type PlaybackSubtitle,
  type PlaybackTemplate,
} from "openvod-jssdk";
import { formatBitrate, formatDuration } from "@/lib/format";
import { getSdk } from "@/lib/sdk";

/**
 * handle 是**可变视图**（switchTemplate / refresh 原位更新，SDK 语义）：React 以快照对象驱动渲染，
 * 每次操作后 snapshot(handle) → setState，避免依赖同一引用的浅比较。
 */
interface PlaybackView {
  media_id: string;
  sid: string;
  manifest_url: string;
  expires_at: string;
  template_id: string;
  templates: PlaybackTemplate[];
  subtitles: PlaybackSubtitle[];
  lyrics: PlaybackLyric[];
}

function snapshot(handle: PlaybackHandle): PlaybackView {
  return {
    media_id: handle.media_id,
    sid: handle.sid,
    manifest_url: handle.manifest_url,
    expires_at: handle.expires_at,
    template_id: handle.template_id,
    templates: handle.templates,
    subtitles: handle.subtitles,
    lyrics: handle.lyrics,
  };
}

function toDeliveryError(e: unknown): DeliveryError {
  return e instanceof DeliveryError ? e : new DeliveryError("internal", String(e), 0);
}

export function PlayView({ mediaId }: { mediaId: string }) {
  const { message } = App.useApp();
  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [view, setView] = useState<PlaybackView | null>(null);
  const [error, setError] = useState<DeliveryError | null>(null);
  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); // 切换清晰度 / 重新播放进行中
  const [reloadToken, setReloadToken] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const handleRef = useRef<PlaybackHandle | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  /** 换源前的播放进度快照（onLoadedMetadata 时恢复；恢复失败静默从头） */
  const resumeRef = useRef<{ time: number; wasPlaying: boolean } | null>(null);

  const boot = useCallback(async () => {
    setError(null);
    setDiagnostic(null);
    setBusy(false);
    setDetail(null);
    setView(null);
    unsubscribeRef.current?.();
    unsubscribeRef.current = null;
    handleRef.current?.dispose();
    handleRef.current = null;
    try {
      const sdk = getSdk();
      const d = await sdk.getMedia(mediaId);
      setDetail(d);
      // play 缺省自动选择模板产物；幂等复用未过期会话（spec.md §6.3）
      const handle = await sdk.play(mediaId);
      handleRef.current = handle;
      setView(snapshot(handle));
      // 自动续签（长播放 / token 到期）：换源由宿主执行（v1 无播放器适配器，player-sdk-spec.md §4.3）
      unsubscribeRef.current = sdk.on("playback:refreshed", (event) => {
        if (event.reason === "manual") return; // 「重新播放」由本页自行换源
        if (event.media_id !== mediaId) return; // 事件按类型收窄，payload 字段直接可用
        const current = handleRef.current;
        if (!current) return;
        const el = videoRef.current;
        resumeRef.current = el ? { time: el.currentTime, wasPlaying: !el.paused } : null;
        setView(snapshot(current));
        setReloadToken((n) => n + 1);
      });
    } catch (e) {
      setError(toDeliveryError(e));
    }
  }, [mediaId]);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 卸载：停自动续签 + 取消事件订阅（服务端会话按 TTL 自然过期，SDK §4.6）
  useEffect(
    () => () => {
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      handleRef.current?.dispose();
      handleRef.current = null;
    },
    [],
  );

  const handleLoadedMetadata = useCallback(() => {
    const el = videoRef.current;
    const resume = resumeRef.current;
    resumeRef.current = null;
    if (!el || !resume) return;
    try {
      el.currentTime = resume.time;
      if (resume.wasPlaying) void el.play().catch(() => {});
    } catch {
      // 恢复失败静默从头，不阻塞播放
    }
  }, []);

  /** 歌词原文：typ=l 共享 token 由 SDK 负责，403 bad_token 时自动重签重试一次 */
  const fetchLyricsText = useCallback(async (track: PlaybackLyric, signal: AbortSignal) => {
    const handle = handleRef.current;
    if (!handle) throw new DeliveryError("internal", "播放会话已释放，请重新加载页面", 0);
    return handle.fetchLyricsText(track, { signal });
  }, []);

  const switchTemplate = useCallback(
    async (templateId: string) => {
      const handle = handleRef.current;
      if (!handle || busy || templateId === handle.template_id) return;
      const el = videoRef.current;
      resumeRef.current = el ? { time: el.currentTime, wasPlaying: !el.paused } : null;
      setBusy(true);
      try {
        await handle.switchTemplate(templateId); // 复用会话换源；失败不改变现有 handle
        setView(snapshot(handle));
      } catch (e) {
        resumeRef.current = null; // 切换失败不打断当前播放：不换源、不恢复进度
        message.error(`切换清晰度失败：${toDeliveryError(e).message}`);
      } finally {
        setBusy(false);
      }
    },
    [busy, message],
  );

  const reload = useCallback(async () => {
    const handle = handleRef.current;
    if (!handle) return;
    resumeRef.current = null;
    setDiagnostic(null);
    setBusy(true);
    try {
      await handle.refresh({ force: true }); // 重新签发 token（复用会话）；URL 未变时靠 reloadToken 强制重载
      setView(snapshot(handle));
      setReloadToken((n) => n + 1);
    } catch (e) {
      setError(toDeliveryError(e));
    } finally {
      setBusy(false);
    }
  }, []);

  if (error) {
    return <PlayError error={error} onRetry={boot} />;
  }

  if (!detail || !view) {
    return (
      <Card>
        <Flex justify="center" style={{ padding: "48px 0" }}>
          <Spin tip="正在获取播放会话…" size="large">
            <div style={{ width: 240, height: 60 }} />
          </Spin>
        </Flex>
      </Card>
    );
  }

  const custom = parseCustomMetadata(detail.custom);
  const templates = view.templates;
  const subtitles = view.subtitles;
  const isAudio = detail.media_type === "AUDIO";

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <div>
        <Link href="/">
          <Button type="text" icon={<ArrowLeftOutlined />}>
            返回列表
          </Button>
        </Link>
      </div>

      {isAudio ? (
        <Card size="small" styles={{ body: { padding: 16 } }}>
          <Flex align="center" gap={20} wrap>
            <div style={{ width: 200, flexShrink: 0 }}>
              <PosterImage src={detail.poster_url} alt={detail.title || mediaId} />
            </div>
            <Space direction="vertical" size={6} style={{ flex: 1, minWidth: 220 }}>
              <Typography.Title level={4} style={{ margin: 0 }}>
                {detail.title || mediaId}
              </Typography.Title>
              <Typography.Text type="secondary">
                {formatDuration(detail.duration_ms)} · 媒资 ID {detail.id}
              </Typography.Text>
              {custom.description ? (
                <Typography.Paragraph type="secondary" ellipsis={{ rows: 2 }} style={{ margin: 0 }}>
                  {custom.description}
                </Typography.Paragraph>
              ) : null}
            </Space>
          </Flex>
        </Card>
      ) : null}

      <PlayerStage
        ref={videoRef}
        src={view.manifest_url}
        subtitles={subtitles}
        reloadToken={reloadToken}
        onLoadedMetadata={handleLoadedMetadata}
        onDiagnostic={setDiagnostic}
        audioOnly={detail.media_type === "AUDIO"}
      />

      <LyricsStage
        tracks={view.lyrics}
        mediaRef={videoRef}
        fetchText={fetchLyricsText}
        height={detail.media_type === "AUDIO" ? 540 : 460}
      />

      {diagnostic ? (
        <Alert
          type="warning"
          showIcon
          closable
          message={diagnostic}
          onClose={() => setDiagnostic(null)}
          action={
            <Button size="small" onClick={reload} loading={busy}>
              重新播放
            </Button>
          }
        />
      ) : null}

      <Card size="small">
        <Flex justify="space-between" align="center" wrap gap={12}>
          <Space align="center" wrap>
            <Typography.Text strong>清晰度</Typography.Text>
            <QualitySwitch
              templates={templates}
              current={view.template_id}
              switching={busy}
              onChange={switchTemplate}
            />
          </Space>
          <Button icon={<ReloadOutlined />} onClick={reload} loading={busy}>
            重新播放
          </Button>
        </Flex>
      </Card>

      <Card
        title={
          <Typography.Text strong style={{ fontSize: isAudio ? 14 : 18 }}>
            {isAudio ? "媒资信息" : detail.title || mediaId}
          </Typography.Text>
        }
        extra={
          isAudio ? null : (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              媒资 ID {detail.id}
            </Typography.Text>
          )
        }
      >
        <Descriptions size="small" column={{ xs: 1, sm: 2 }}>
          <Descriptions.Item label="分类">{custom.category?.path ?? "—"}</Descriptions.Item>
          <Descriptions.Item label="时长">{formatDuration(detail.duration_ms)}</Descriptions.Item>
          {isAudio ? (
            <>
              <Descriptions.Item label="音频编码">{detail.probe?.audio_codec ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="码率">{formatBitrate(detail.probe?.bitrate_bps)}</Descriptions.Item>
              <Descriptions.Item label="采样率">
                {detail.probe?.sample_rate ? `${(detail.probe.sample_rate / 1000).toFixed(1)} kHz` : "—"}
              </Descriptions.Item>
              <Descriptions.Item label="声道">
                {detail.probe?.channels
                  ? `${detail.probe.channels}（${detail.probe.channel_layout ?? "—"}）`
                  : "—"}
              </Descriptions.Item>
            </>
          ) : (
            <>
              <Descriptions.Item label="分辨率">
                {detail.probe?.width && detail.probe?.height
                  ? `${detail.probe.width}×${detail.probe.height}`
                  : "—"}
              </Descriptions.Item>
              <Descriptions.Item label="码率">{formatBitrate(detail.probe?.bitrate_bps)}</Descriptions.Item>
              <Descriptions.Item label="视频编码">{detail.probe?.video_codec ?? "—"}</Descriptions.Item>
              <Descriptions.Item label="音频编码">{detail.probe?.audio_codec ?? "—"}</Descriptions.Item>
            </>
          )}
          <Descriptions.Item label="描述" span="filled">
            {custom.description ?? "—"}
          </Descriptions.Item>
          <Descriptions.Item label="标签" span="filled">
            {custom.tags?.length ? (
              <Space size={4} wrap>
                {custom.tags.map((t) => (
                  <Tag key={t} style={{ marginInlineEnd: 0 }}>
                    {t}
                  </Tag>
                ))}
              </Space>
            ) : (
              "—"
            )}
          </Descriptions.Item>
        </Descriptions>
      </Card>
    </Space>
  );
}

/**
 * 清晰度控件（spec.md §11.4）：像视频网站一样始终给出下拉——
 *   - 无论 1 套还是上百套产物都可切换（下拉自身可滚动，不挤占布局）；
 *   - 选中项 = 当前播放产物（进入播放页由分发端自动选 templates[] 第一项，见 §6.3）；
 *   - 旧布局（templates 为空）显示禁用的「默认产物」占位，保证控件位置一致。
 */
function QualitySwitch({
  templates,
  current,
  switching,
  onChange,
}: {
  templates: PlaybackTemplate[];
  current: string;
  switching: boolean;
  onChange: (templateId: string) => void;
}) {
  const empty = templates.length === 0;
  const options: { value: string; label: string; disabled?: boolean }[] = empty
    ? [{ value: "", label: "默认产物", disabled: true }]
    : templates.map((t) => ({
        value: t.id,
        label: `${templateLabel(t)}${t.is_default ? "（默认）" : ""}`,
      }));
  // 显式请求旧布局（current=""）而媒资同时有模板子树时——补占位项，避免下拉显示空白
  if (!empty && current && !templates.some((t) => t.id === current)) {
    options.unshift({ value: current, label: `模板 ${current.slice(0, 8)}` });
  }
  return (
    <Select
      size="small"
      style={{ minWidth: 180 }}
      value={empty ? "" : current || templates[0].id}
      options={options}
      loading={switching}
      disabled={switching || empty}
      popupMatchSelectWidth={false}
      onChange={(v) => onChange(v)}
    />
  );
}

function PlayError({ error, onRetry }: { error: DeliveryError; onRetry: () => void }) {
  // 501：预览账号未配置（服务端给出配置说明）；0：网络 / CORS；409：产物 / 并发上限（hint 给出排查方向）
  const extra =
    error.status === 501
      ? "配置 PLAYER_PREVIEW_USERNAME / PLAYER_PREVIEW_PASSWORD（或回退 DELIVERY_PREVIEW_*）后重启 player；账号用 `bun apps/admin/scripts/bootstrap-playback.ts` 创建"
      : error.status === 409
        ? error.hint
        : error.status === 0
          ? "请确认分发端已启动，且 player 服务端的 DELIVERY_BASE_URL 可达（浏览器请求经 /api/delivery 同源代理，无需浏览器直连分发端）"
          : error.hint;
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <Link href="/">
        <Button type="text" icon={<ArrowLeftOutlined />}>
          返回列表
        </Button>
      </Link>
      <Alert
        type={error.status === 501 ? "warning" : "error"}
        showIcon
        message={`无法播放（${error.code}）`}
        description={
          <Space direction="vertical" size={4}>
            <span>{error.message}</span>
            {extra ? <span style={{ color: "rgba(0,0,0,0.45)" }}>{extra}</span> : null}
          </Space>
        }
        action={
          <Button size="small" onClick={onRetry}>
            重试
          </Button>
        }
      />
    </Space>
  );
}
