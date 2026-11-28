"use client";

// am-lyrics 歌词舞台（ADR-0024）：只负责渲染与时钟桥，媒体元素由调用方提供。
// 管理端有两个宿主：音频原始文件的预览（AmLyricsPreview）与产物试听弹窗（AudioLyricsPanel）。
//
// 属性不走 JSX：@lit/react 的包装只在 useLayoutEffect 里写 prop，且**首次 update 前写入会被
// 组件初始化流程吞掉**（实测 ttml 有值仍显示 “No lyrics found.”）。这里用 callback ref +
// 宏任务延后写入，并自己挂 line-click，不依赖包装层。
import { Alert, Flex, Spin } from "antd";
import dynamic from "next/dynamic";
import {
  useCallback,
  useEffect,
  useRef,
  type ComponentType,
  type CSSProperties,
  type RefObject,
} from "react";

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

/** /react 入口只导出 React 包装，不会注册自定义元素；必须先 import am-lyrics.js */
const AmLyrics = dynamic(
  () =>
    import("@uimaxbai/am-lyrics/am-lyrics.js").then(() =>
      import("@uimaxbai/am-lyrics/react").then((m) => m.AmLyrics),
    ),
  { ssr: false },
) as unknown as ComponentType<Record<string, unknown>>;

/**
 * 隐藏组件自带的页脚内容与下载区（下载区会列出第三方歌词源，产品界面不应出现）。
 * 只隐藏内容：`.lyrics-footer` 参与滚动高度计算（offsetTop/offsetHeight）并带 50vh 底部留白，
 * display:none 会把滚动高度压成容器高度，自动滚动目标被 clamp 到 0（滚一下就跳回顶部）。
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

/** 歌词顶部留白（组件默认 12%）：让当前行更靠下，视觉上不贴顶 */
const TOP_PADDING_STYLE: CSSProperties & { "--lyrics-scroll-padding-top": string } = {
  "--lyrics-scroll-padding-top": "25%",
};

interface AmLyricsStageProps {
  /** 正在播放的媒体元素（video / audio 均可） */
  mediaRef: RefObject<HTMLMediaElement | null>;
  /** 已完成翻译适配的 TTML；null = 仍在加载或没有可展示条目 */
  ttml: string | null;
  error?: string | null;
  height?: number;
  /** 空态文案（无歌词轨时展示，默认 “No source”） */
  emptyText?: string;
}

export function AmLyricsStage({ mediaRef, ttml, error, height = 440, emptyText }: AmLyricsStageProps) {
  const lyricsRef = useRef<AmLyricsElement | null>(null);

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
   * callback ref + 延后写入：dynamic 引入导致首次提交时 ref 还是 null；同步写又会被元素的
   * 首次初始化吞掉，所以统一延后一个宏任务再赋属性。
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

  return (
    <div style={{ position: "relative", height, background: "#0a0a0d", overflow: "hidden" }}>
      {/* 变量必须写在元素自身的 inline style 上：组件的 :host 规则里也声明了同名变量，继承会被它覆盖 */}
      {ttml ? (
        <AmLyrics
          ref={attach}
          style={{ display: "block", height: "100%", ...TOP_PADDING_STYLE }}
        />
      ) : (
        <Flex align="center" justify="center" style={{ height: "100%", padding: 16 }}>
          {error ? (
            <Alert type="warning" showIcon message="歌词加载失败" description={error} />
          ) : emptyText ? (
            <span style={{ color: "rgba(255,255,255,0.45)", fontSize: 13 }}>{emptyText}</span>
          ) : (
            <Spin />
          )}
        </Flex>
      )}
    </div>
  );
}
