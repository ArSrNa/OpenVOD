// 管理端音频预览的 TTML 工具（ADR-0024）：普通字幕（VTT / SRT / LRC 已由上传链路归一化成 WebVTT）
// 转成 **行级** TTML —— 只有整行 begin/end、没有逐字 span，交给 ttml-lyrics 逐行滚动展示。
import type { VttCue } from "./vtt-cues";

/** WebVTT 正文里的内联标记（`<b>` / `<c.x>` / `<00:00:01.000>` 等）预览时直接丢弃 */
const VTT_INLINE_TAG_RE = /<[^>]*>/g;

/** 先解实体再转义，避免 `&amp;` 被二次转义成 `&amp;amp;` */
function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&"); // 必须最后解，避免 &amp;lt; 被还原成标签
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

/** 毫秒 → TTML 时钟（hh:mm:ss.mmm） */
export function ttmlTime(ms: number): string {
  const total = Math.max(0, Math.round(ms));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1_000);
  return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}.${pad(total % 1_000, 3)}`;
}

/** 一行 cue 正文 → TTML 富文本（多行转 `<br/>`，去掉 VTT 内联标记后转义） */
function cueTextToTtml(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => escapeXml(decodeXml(line.replace(VTT_INLINE_TAG_RE, ""))).trim())
    .filter((line) => line.length > 0)
    .join("<br/>");
}

/**
 * WebVTT 条目 → 行级 TTML。
 * 刻意不生成逐字 span：不能凭空造逐字时间，只按整行时间滚动展示。
 * 无 cue 时返回 `null`（调用方展示「无可预览条目」而不是空白舞台）。
 */
export function cuesToTtml(cues: readonly VttCue[]): string | null {
  const body = cues
    .map((cue) => {
      const text = cueTextToTtml(cue.text);
      if (!text) return "";
      return `<p begin="${ttmlTime(cue.start)}" end="${ttmlTime(cue.end)}">${text}</p>`;
    })
    .join("");
  if (!body) return null;

  const start = ttmlTime(Math.min(...cues.map((c) => c.start)));
  const end = ttmlTime(Math.max(...cues.map((c) => c.end)));
  return (
    `<tt xmlns="http://www.w3.org/ns/ttml" xml:lang="zh-CN">` +
    `<head><metadata/></head>` +
    `<body dur="${end}"><div begin="${start}" end="${end}">${body}</div></body>` +
    `</tt>`
  );
}
