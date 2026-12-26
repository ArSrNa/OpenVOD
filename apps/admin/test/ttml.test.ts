// TTML 校验单测：只接受 root 为 <tt> 的文档（音频歌词仅接受 TTML，ADR-0024 修订）
import { describe, expect, it } from "bun:test";
import { TtmlError, validateTtmlText } from "../src/lib/ttml";

describe("validateTtmlText", () => {
  it("接受带 XML 声明 / 注释的 <tt> 文档，并去除 BOM 与首尾空白", () => {
    const doc = `\uFEFF  <?xml version="1.0" encoding="UTF-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="0s" end="1s">你好</p></body></tt>  `;
    expect(validateTtmlText(doc)).toBe(
      `<?xml version="1.0" encoding="UTF-8"?>\n<tt xmlns="http://www.w3.org/ns/ttml"><body><p begin="0s" end="1s">你好</p></body></tt>`,
    );
  });

  it("拒绝非 TTML：普通文本 / VTT / LRC / 根元素不是 tt", () => {
    for (const bad of [
      "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n你好",
      "[00:00.00]你好",
      "<p>只有段落</p>",
      "<div><tt></tt></div>",
      "<tt>未闭合",
      "<html><body>不是歌词</body></html>",
    ]) {
      expect(() => validateTtmlText(bad)).toThrow(TtmlError);
    }
  });
});
