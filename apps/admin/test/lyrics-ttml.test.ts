/// <reference types="bun" />

// 管理端音频预览的 TTML 工具守卫（ADR-0024）：普通字幕只能生成「行级」TTML，不能凭空造逐字时间。
import { describe, expect, test } from "bun:test";

import { cuesToTtml, ttmlTime } from "../src/lib/lyrics-ttml";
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
