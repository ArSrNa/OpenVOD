"use client";

// 音频预览（ADR-0024）：原片 `<audio>`（管理端同源 /original）+ am-lyrics 歌词舞台。
// TTML 歌词轨直接吃原文（逐字），普通字幕由调用方先转成行级 TTML（逐行）。
import { useRef } from "react";

import { AmLyricsStage } from "./AmLyricsStage";

interface AmLyricsPreviewProps {
  /** 原片地址（管理端同源 `/api/admin/media/{id}/original`） */
  src: string;
  /** 已完成翻译适配的 TTML；null = 仍在加载或没有可展示条目 */
  ttml: string | null;
  /** 加载 / 解析失败信息（优先于加载态展示） */
  error?: string | null;
  height?: number;
}

export function AmLyricsPreview({ src, ttml, error, height = 440 }: AmLyricsPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  return (
    <div>
      <AmLyricsStage mediaRef={audioRef} ttml={ttml} error={error} height={height} />
      <audio ref={audioRef} src={src} controls autoPlay style={{ width: "100%", marginTop: 12 }} />
    </div>
  );
}
