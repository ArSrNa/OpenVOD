// TTML 歌词文本校验（ADR-0024）：只接受 root 为 <tt> 的 TTML 文档。
// 纯函数便于单测；错误消息统一由调用方包装成业务错误。
export class TtmlError extends Error {}

const ROOT_TT_HEADS = /^(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE[^>]*>\s*)?<tt(?:\s|>)/i;

export function validateTtmlText(text: string): string {
  const t = text.replace(/^\uFEFF/, "").trim();
  if (!t.startsWith("<") || !ROOT_TT_HEADS.test(t) || !/<\/tt>\s*$/i.test(t)) {
    throw new TtmlError("歌词文件不是合法的 TTML（根元素必须是 <tt>）");
  }
  return t;
}
