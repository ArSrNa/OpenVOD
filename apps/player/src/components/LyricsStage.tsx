"use client";

// TTML 歌词舞台（ADR-0024）：交给 <ttml-lyrics> 渲染，宿主只负责两件事——
//   1. 用 handle.fetchLyricsText 拉 typ=l 签名地址的原文（403 bad_token 由 SDK 重签重试）；
//   2. 每帧把媒体时钟（秒）写成组件的毫秒时间。
// 组件原生支持行内译文与 Apple metadata 译文，不需要在拉取后做翻译适配。
import { Alert, Card, Flex, Select, Spin, Typography } from "antd";
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import { DeliveryError, type PlaybackLyric } from "openvod-jssdk";
import type { TTMLLyrics } from "ttml-lyrics";

interface LyricsStageProps {
  /** play 下发的歌词轨（url 为空 = 策略未开放，直接不展示） */
  tracks: PlaybackLyric[];
  /** 每次现取：切换清晰度 / 重新播放会重建媒体元素 */
  mediaRef: RefObject<HTMLVideoElement | null>;
  /** 拉取 TTML 原文（由播放句柄提供，带重签重试） */
  fetchText: (track: PlaybackLyric, signal: AbortSignal) => Promise<string>;
  /** 舞台高度：纯音频没有画面，给歌词更多空间 */
  height?: number;
}

function describeError(error: unknown): string {
  if (error instanceof DeliveryError) {
    return error.code === "lyrics_not_allowed" ? "该账号的分发策略未开放歌词" : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function LyricsStage({ tracks, mediaRef, fetchText, height = 440 }: LyricsStageProps) {
  // 策略关闭时后端仍下发轨道元信息（url 为空），这些不该出现在播放页
  const playable = tracks.filter((t) => t.url.length > 0);
  const [trackId, setTrackId] = useState("");
  const [ttml, setTtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const lyricsRef = useRef<TTMLLyrics | null>(null);
  const fetchRef = useRef(fetchText);
  fetchRef.current = fetchText;
  // 点击歌词行跳转（lineclick 的 startTime / endTime 为毫秒）
  const seek = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ startTime?: number }>).detail;
      const media = mediaRef.current;
      if (!media || typeof detail?.startTime !== "number") return;
      media.currentTime = detail.startTime / 1000;
    },
    [mediaRef],
  );
  const attach = useCallback(
    (node: TTMLLyrics | null) => {
      const prev = lyricsRef.current;
      if (prev && prev !== node) prev.removeEventListener("lineclick", seek);
      lyricsRef.current = node;
      node?.addEventListener("lineclick", seek);
    },
    [seek],
  );

  // 自定义元素在模块导入时通过 customElements.define 注册，只能在浏览器加载
  useEffect(() => {
    let cancelled = false;
    void import("ttml-lyrics").then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // 默认轨：is_default 优先；列表变化（换源 / 重签）后保持当前选择
  useEffect(() => {
    if (playable.length === 0) {
      setTrackId("");
      return;
    }
    setTrackId((prev) => {
      if (playable.some((t) => t.id === prev)) return prev;
      return (playable.find((t) => t.is_default) ?? playable[0]).id;
    });
  }, [tracks]); // playable 是派生数组，按 tracks 追踪

  // 歌词原文：按轨道 ID 拉取；重签导致 URL 变化不重复拉取（文本与 token 无关）
  useEffect(() => {
    if (!trackId) {
      setTtml(null);
      setError(null);
      return;
    }
    const track = playable.find((t) => t.id === trackId);
    if (!track) {
      setTtml(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setTtml(null);
    fetchRef
      .current(track, controller.signal)
      .then((raw) => {
        if (!controller.signal.aborted) setTtml(raw);
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(describeError(e));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // 只按轨道切；token 重签会让 tracks 换一批新 URL，但 TTML 原文没变，不该重新拉取（避免歌词闪一下）
  }, [trackId]);

  useEffect(() => {
    const view = lyricsRef.current;
    if (!view || !ttml) return;
    void view.setLyricLines(ttml);
  }, [ttml, ready]);

  // 时钟桥：媒体秒 → 组件毫秒；组件自己的 rAF 循环负责逐帧渲染
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const media = mediaRef.current;
      const view = lyricsRef.current;
      if (media && view) view.setCurrentTime(media.currentTime * 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mediaRef]);

  if (playable.length === 0) return null;

  const current = playable.find((t) => t.id === trackId) ?? playable[0];

  return (
    <Card
      size="small"
      title={<Typography.Text strong>歌词</Typography.Text>}
      extra={
        playable.length > 1 ? (
          <Select
            size="small"
            value={current.id}
            onChange={setTrackId}
            style={{ minWidth: 160 }}
            popupMatchSelectWidth={false}
            options={playable.map((t) => ({
              value: t.id,
              label: `${t.label}${t.is_default ? "（默认）" : ""}`,
            }))}
          />
        ) : (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {current.label}
          </Typography.Text>
        )
      }
      styles={{ body: { padding: 0 } }}
    >
      <div style={{ position: "relative", height, background: "#0a0a0d", overflow: "hidden" }}>
        {ready && ttml ? (
          createElement("ttml-lyrics", {
            ref: attach,
            style: { display: "block", height: "100%" },
          })
        ) : (
          <Flex align="center" justify="center" style={{ height: "100%", padding: 16 }}>
            {error ? (
              <Alert type="warning" showIcon message="歌词加载失败" description={error} />
            ) : (
              <Spin spinning={loading} />
            )}
          </Flex>
        )}
      </div>
    </Card>
  );
}
