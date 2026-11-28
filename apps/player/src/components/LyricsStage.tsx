"use client";

// TTML 歌词舞台（ADR-0024）：交给 am-lyrics（MPL-2.0）渲染，宿主只负责两件事——
//   1. 用 handle.fetchLyricsText 拉 typ=l 签名地址的原文（403 bad_token 由 SDK 重签重试）；
//   2. 每帧把媒体时钟（秒）写成组件的毫秒 currentTime。
// 组件不解析歌词，也不访问任何第三方源：`noAutoAlternates` 关掉自动换源，页脚 / 下载区在
// 挂载后隐藏（Shadow DOM 内部，外部 CSS 够不到，只能注入一条 style）。
import { Alert, Card, Flex, Select, Spin, Typography } from "antd";
import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type RefObject,
} from "react";

import { DeliveryError, type PlaybackLyric } from "openvod-jssdk";
import { adaptTtmlTranslations } from "@/lib/ttml";

interface AmLyricsElement extends HTMLElement {
  currentTime: number;
  paused: boolean;
  ttml?: string;
  showTranslation?: boolean;
  autoScroll?: boolean;
  interpolate?: boolean;
  noAutoAlternates?: boolean;
  requestUpdate?: () => void;
}

/** /react 入口不注册自定义元素，必须先 import am-lyrics.js，否则只会渲染出空标签 */
const AmLyrics = dynamic(
  () =>
    import("@uimaxbai/am-lyrics/am-lyrics.js").then(() =>
      import("@uimaxbai/am-lyrics/react").then((m) => m.AmLyrics),
    ),
  { ssr: false },
) as unknown as ComponentType<Record<string, unknown>>;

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

/**
 * 隐藏组件自带的页脚内容与下载区（下载区会列出第三方歌词源，产品界面不应出现）。
 * 注意只隐藏内容：`.lyrics-footer` 本身参与滚动高度计算（offsetTop/offsetHeight）并带 50vh 底部留白，
 * display:none 会把滚动高度压成容器高度，导致自动滚动目标被 clamp 到 0（滚一下就跳回顶部）。
 */
function trimChrome(view: AmLyricsElement): void {
  const root = view.shadowRoot;
  if (!root || view.dataset.openvodChromeTrimmed === "1") return;
  const style = document.createElement("style");
  style.textContent =
    ".lyrics-footer .footer-content,.lyrics-footer .source-switch-btn,.download-controls{display:none!important}";
  root.appendChild(style);
  view.dataset.openvodChromeTrimmed = "1";
}

function describeError(error: unknown): string {
  if (error instanceof DeliveryError) {
    return error.code === "lyrics_not_allowed" ? "该账号的分发策略未开放歌词" : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

/** 歌词顶部留白（组件默认 12%）：让当前行更靠下，不贴顶 */
const TOP_PADDING_STYLE: CSSProperties & { "--lyrics-scroll-padding-top": string } = {
  "--lyrics-scroll-padding-top": "25%",
};

export function LyricsStage({ tracks, mediaRef, fetchText, height = 440 }: LyricsStageProps) {
  // 策略关闭时后端仍下发轨道元信息（url 为空），这些不该出现在播放页
  const playable = tracks.filter((t) => t.url.length > 0);
  const [trackId, setTrackId] = useState("");
  const [ttml, setTtml] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lyricsRef = useRef<AmLyricsElement | null>(null);
  const fetchRef = useRef(fetchText);
  fetchRef.current = fetchText;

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
        if (!controller.signal.aborted) setTtml(adaptTtmlTranslations(raw));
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

  // 时钟桥：媒体秒 → 组件毫秒；顺便把 Shadow DOM 里的附加 UI 收掉
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const media = mediaRef.current;
      const view = lyricsRef.current;
      if (media && view) {
        view.currentTime = media.currentTime * 1000;
        view.paused = media.paused;
        trimChrome(view);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [mediaRef]);

  // 点击歌词跳转（组件把行首时间以毫秒抛在 event.detail.timestamp）
  const seek = useCallback(
    (event: Event) => {
      const detail = (event as CustomEvent<{ timestamp?: number }>).detail;
      const media = mediaRef.current;
      if (!media || typeof detail?.timestamp !== "number") return;
      media.currentTime = detail.timestamp / 1000;
    },
    [mediaRef],
  );

  /**
   * 属性自己写，不走 @lit/react 的 prop 映射：包装层在部分打包 / 条件导出下不会把 prop 写进元素，
   * 元素拿不到 ttml 就只剩 “No lyrics found.”。callback ref 在元素真正挂载时执行，
   * 也覆盖 dynamic 引入导致的首次挂载延迟；属性延后一个宏任务写，避开元素首次初始化。
   */
  const applyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const attach = useCallback(
    (node: AmLyricsElement | null) => {
      const prev = lyricsRef.current;
      if (prev && prev !== node) prev.removeEventListener("line-click", seek);
      lyricsRef.current = node;
      if (applyTimer.current) {
        clearTimeout(applyTimer.current);
        applyTimer.current = null;
      }
      if (!node) return;
      node.addEventListener("line-click", seek);
      if (!ttml) return;
      applyTimer.current = setTimeout(() => {
        applyTimer.current = null;
        const view = lyricsRef.current;
        if (!view || view !== node) return;
        view.ttml = ttml;
        view.autoScroll = true;
        view.interpolate = true;
        view.noAutoAlternates = true;
        view.showTranslation = true;
        view.requestUpdate?.();
      }, 0);
    },
    [seek, ttml],
  );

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
        {ttml ? (
          // 变量写在元素 inline style：组件的 :host 规则也声明了同名变量，继承值会被覆盖
          <AmLyrics
            ref={attach}
            style={{ display: "block", height: "100%", ...TOP_PADDING_STYLE }}
          />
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
