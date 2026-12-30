"use client";

// 音频预览（ADR-0024）：原片 `<audio>`（管理端同源 /original）+ ttml-lyrics 歌词舞台。
import { useRef } from "react";

import { TtmlLyricsStage } from "./TtmlLyricsStage";

interface TtmlLyricsPreviewProps {
  /** 原片地址（管理端同源 `/api/admin/media/{id}/original`） */
  src: string;
  /** TTML 原文；null = 仍在加载或没有可展示条目 */
  ttml: string | null;
  /** 加载 / 解析失败信息（优先于加载态展示） */
  error?: string | null;
  height?: number;
}

export function TtmlLyricsPreview({ src, ttml, error, height = 440 }: TtmlLyricsPreviewProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  return (
    <div>
      <TtmlLyricsStage mediaRef={audioRef} ttml={ttml} error={error} height={height} />
      <audio ref={audioRef} src={src} controls autoPlay style={{ width: "100%", marginTop: 12 }} />
    </div>
  );
}
