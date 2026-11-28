// AMLL 风格 TTML 把译文写成行内 `<span ttm:role="x-translation">`，但 am-lyrics 只读
// Apple 的元数据级翻译（`<translation><text for="L1">`）。这里在交给渲染器之前做一次适配：
// 抽出内联译文 → 删掉行内 span（否则译文会被当成歌词拼进正文）→ 补 metadata 翻译块。
// 只改翻译的表达形式，不动时间轴与音节结构。

const TRANSLATION_SPAN_RE = /<span\b[^>]*ttm:role="x-translation"[^>]*>([\s\S]*?)<\/span>/g;
const PARAGRAPH_RE = /<p\b[^>]*itunes:key="([^"]+)"[^>]*>([\s\S]*?)<\/p>/g;

/** 先解实体再转义，否则源文件里的 `&amp;` 会被二次转义成 `&amp;amp;` */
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

function stripTags(html: string): string {
  return decodeXml(html.replace(/<[^>]+>/g, "")).trim();
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 无内联翻译时原样返回（幂等：已适配过的 TTML 不会再被改写） */
export function adaptTtmlTranslations(source: string): string {
  const translations: Array<{ key: string; text: string }> = [];

  const out = source.replace(PARAGRAPH_RE, (whole, key: string, inner: string) => {
    let text = "";
    const cleaned = inner.replace(TRANSLATION_SPAN_RE, (_span, content: string) => {
      text += stripTags(content);
      return "";
    });
    if (text) translations.push({ key, text });
    return whole.replace(inner, cleaned);
  });

  if (translations.length === 0) return source;

  const block =
    `<translations xml:lang="zh-CN">` +
    translations
      .map(
        (t) =>
          `<translation for="${escapeXml(t.key)}"><text for="${escapeXml(t.key)}">${escapeXml(
            t.text,
          )}</text></translation>`,
      )
      .join("") +
    `</translations>`;

  return out.replace("</metadata>", `${block}</metadata>`);
}
