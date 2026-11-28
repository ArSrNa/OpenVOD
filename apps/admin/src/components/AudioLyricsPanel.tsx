"use client";

// 音频产物试听弹窗里的歌词区（ADR-0024）：产物是 audio-only HLS，媒体元素由 HlsPreviewPlayer 提供。
// 有 TTML 轨：下拉选择 → 拉原文 → 翻译适配 → AmLyricsStage 逐字渲染（与时钟同步）。
// 没有 TTML 轨：下拉与舞台都显示 “No source”，而不是留空白。
import { Card, Flex, Select, Typography } from "antd";
import { useEffect, useRef, useState, type RefObject } from "react";

import { adaptTtmlTranslations } from "@/lib/lyrics-ttml";
import { AmLyricsStage } from "./AmLyricsStage";

interface LyricsTrack {
  id: string;
  label: string;
  is_default: boolean;
}

async function readError(res: Response, fallback: string): Promise<Error> {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: { message?: string } };
    if (body.error?.message) return new Error(body.error.message);
  } catch {
    // 非 JSON 响应（网关错误页等）退回状态码 / 原文
  }
  return new Error(text.slice(0, 300) || `${fallback}（HTTP ${res.status}）`);
}

export function AudioLyricsPanel({
  mediaId,
  mediaRef,
}: {
  mediaId: string;
  /** HlsPreviewPlayer 的媒体元素（换源 / 重挂后由它更新） */
  mediaRef: RefObject<HTMLMediaElement | null>;
}) {
  const [tracks, setTracks] = useState<LyricsTrack[] | null>(null);
  const [selected, setSelected] = useState("");
  const [ttml, setTtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contentSeq = useRef(0);

  // 轨道列表；默认取 is_default → 第一条
  useEffect(() => {
    let cancelled = false;
    setTracks(null);
    setSelected("");
    setTtml(null);
    setError(null);
    fetch(`/api/admin/media/${mediaId}/lyrics`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw await readError(res, "歌词列表加载失败");
        return (await res.json()) as { items?: LyricsTrack[] };
      })
      .then((data) => {
        if (cancelled) return;
        const items = data.items ?? [];
        setTracks(items);
        setSelected((items.find((t) => t.is_default) ?? items[0])?.id ?? "");
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setTracks([]);
        setError(e instanceof Error ? e.message : "歌词列表加载失败");
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId]);

  // 选中轨的 TTML 原文
  useEffect(() => {
    if (!selected) {
      setTtml(null);
      return;
    }
    const seq = (contentSeq.current += 1);
    let cancelled = false;
    setTtml(null);
    setError(null);
    fetch(`/api/admin/media/${mediaId}/lyrics/${selected}/content`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw await readError(res, "歌词加载失败");
        return res.text();
      })
      .then((raw) => {
        if (!cancelled && contentSeq.current === seq) setTtml(adaptTtmlTranslations(raw));
      })
      .catch((e: unknown) => {
        if (!cancelled && contentSeq.current === seq) {
          setError(e instanceof Error ? e.message : "歌词加载失败");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [mediaId, selected]);

  const loaded = tracks !== null;
  const empty = loaded && tracks.length === 0;
  const options: { value: string; label: string; disabled?: boolean }[] = empty
    ? [{ value: "", label: "No source", disabled: true }]
    : (tracks ?? []).map((t) => ({
        value: t.id,
        label: `${t.label}${t.is_default ? "（默认）" : ""}`,
      }));

  return (
    <Card
      size="small"
      title={<Typography.Text strong>歌词</Typography.Text>}
      extra={
        <Select
          size="small"
          style={{ minWidth: 200 }}
          value={empty ? "" : selected || undefined}
          onChange={(v: string) => setSelected(v)}
          loading={!loaded}
          disabled={!loaded || empty}
          popupMatchSelectWidth={false}
          placeholder={empty ? "No source" : "选择歌词轨"}
          options={options}
        />
      }
      style={{ marginTop: 12 }}
      styles={{ body: { padding: 0 } }}
    >
      {empty && !error ? (
        <Flex align="center" justify="center" style={{ height: 120, background: "#0a0a0d" }}>
          <Typography.Text style={{ color: "rgba(255,255,255,0.45)", fontSize: 13 }}>
            No source（该媒资还没有 TTML 歌词）
          </Typography.Text>
        </Flex>
      ) : (
        <AmLyricsStage
          mediaRef={mediaRef}
          ttml={ttml}
          error={error}
          height={280}
          emptyText={loaded && !selected ? "No source" : undefined}
        />
      )}
    </Card>
  );
}
