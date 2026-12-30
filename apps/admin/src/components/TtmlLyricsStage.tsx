"use client";

// TTML 歌词舞台（ADR-0024）：<ttml-lyrics> 渲染，宿主只负责把原文与媒体时钟交给它。
// 组件自带逐词高亮、行内 / 侧车译文、合唱分栏与间奏动画，无需额外做翻译适配。
import { Alert, Flex, Spin } from "antd";
import {
  createElement,
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { TTMLLyrics } from "ttml-lyrics";

interface TtmlLyricsStageProps {
  /** 正在播放的媒体元素（video / audio 均可） */
  mediaRef: RefObject<HTMLMediaElement | null>;
  /** TTML 原文；null = 仍在加载或没有可展示条目 */
  ttml: string | null;
  error?: string | null;
  height?: number;
  /** 空态文案（无歌词轨时展示，默认不显示） */
  emptyText?: string;
}

export function TtmlLyricsStage({ mediaRef, ttml, error, height = 440, emptyText }: TtmlLyricsStageProps) {
  const lyricsRef = useRef<TTMLLyrics | null>(null);
  const [ready, setReady] = useState(false);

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

  return (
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
