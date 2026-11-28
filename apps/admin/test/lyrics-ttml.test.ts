/// <reference types="bun" />

// 管理端音频预览的 TTML 工具守卫（ADR-0024）：
//   - 普通字幕只能生成「行级」TTML（不能凭空造逐字时间）；
//   - AMLL 行内译文必须挪到 metadata，否则会被当歌词拼进正文。
import { describe, expect, test } from "bun:test";

import { adaptTtmlTranslations, cuesToTtml, ttmlTime } from "../src/lib/lyrics-ttml";
import type { VttCue } from "../src/lib/vtt-cues";

describe("ttmlTime", () => {
  test("补零到 hh:mm:ss.mmm", () => {
    expect(ttmlTime(0)).toBe("00:00:00.000");
    expect(ttmlTime(2_500)).toBe("00:00:02.500");
    expect(ttmlTime(3_723_456)).toBe("01:02:03.456");
  });
});

describe("cuesToTtml", () => {
  const cues: VttCue[] = [
    { start: 1_000, end: 2_500, text: "第一行" },
    { start: 3_000, end: 6_000, text: "two\nlines & <i>tag</i>" },
  ];

  test("生成行级 TTML：只有 p 时间轴，没有逐字 span", () => {
    const out = cuesToTtml(cues);
    expect(out).not.toBeNull();
    expect(out).toContain('<p begin="00:00:01.000" end="00:00:02.500">第一行</p>');
    expect(out).toContain('<p begin="00:00:03.000" end="00:00:06.000">two<br/>lines &amp; tag</p>');
    expect(out).not.toContain("<span");
    expect(out).toContain('<body dur="00:00:06.000">');
    expect(out).toContain('<div begin="00:00:01.000" end="00:00:06.000">');
  });

  test("没有可展示条目时返回 null（调用方据此提示，而不是给空舞台）", () => {
    expect(cuesToTtml([])).toBeNull();
    expect(cuesToTtml([{ start: 0, end: 1_000, text: "<b></b>" }])).toBeNull();
  });
});

const TTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal"><head><metadata><ttm:agent type="person" xml:id="v1"/></metadata></head><body dur="00:20.000"><div begin="00:10.000" end="00:20.000"><p begin="00:10.000" end="00:12.000" ttm:agent="v1" itunes:key="L1"><span begin="00:10.000" end="00:11.000">Seek</span> <span begin="00:11.000" end="00:12.000">light</span><span ttm:role="x-translation" xml:lang="zh-CN">追寻光 &amp; 光</span></p></div></body></tt>`;

describe("adaptTtmlTranslations", () => {
  test("行内译文挪到 metadata，正文不再混入译文", () => {
    const out = adaptTtmlTranslations(TTML);
    expect(out).not.toContain("x-translation");
    expect(out).toContain('<translation for="L1"><text for="L1">追寻光 &amp; 光</text></translation>');
    expect(out.split("追寻光").length - 1).toBe(1);
  });

  test("幂等且不影响时间轴", () => {
    const once = adaptTtmlTranslations(TTML);
    expect(adaptTtmlTranslations(once)).toBe(once);
    expect(once).toContain('<span begin="00:10.000" end="00:11.000">Seek</span>');
  });

  test("无行内译文时原样返回", () => {
    const plain = TTML.replace(/<span ttm:role="x-translation"[^>]*>[^<]*<\/span>/, "");
    expect(adaptTtmlTranslations(plain)).toBe(plain);
  });
});
