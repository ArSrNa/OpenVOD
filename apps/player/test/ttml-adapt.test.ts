/// <reference types="bun" />

// TTML 翻译适配守卫（ADR-0024）：am-lyrics / Braccato 都只读 Apple 的 metadata 翻译，
// 而 AMLL 导出的文件把译文写成行内 span；适配必须「挪走译文」而不是「复制译文」。
import { describe, expect, test } from "bun:test";

import { adaptTtmlTranslations } from "../src/lib/ttml";

const TTML = `<tt xmlns="http://www.w3.org/ns/ttml" xmlns:ttm="http://www.w3.org/ns/ttml#metadata" xmlns:itunes="http://music.apple.com/lyric-ttml-internal" itunes:timing="Word"><head><metadata><ttm:agent type="person" xml:id="v1"/></metadata></head><body dur="00:20.000"><div begin="00:10.000" end="00:20.000"><p begin="00:10.000" end="00:12.000" ttm:agent="v1" itunes:key="L1"><span begin="00:10.000" end="00:11.000">Seek</span> <span begin="00:11.000" end="00:12.000">light</span><span ttm:role="x-translation" xml:lang="zh-CN">追寻光 &amp; 光</span></p></div></body></tt>`;

describe("adaptTtmlTranslations", () => {
  test("行内译文挪到 metadata：正文去掉 span，翻译同时带 for", () => {
    const out = adaptTtmlTranslations(TTML);
    expect(out).not.toContain("x-translation");
    expect(out).toContain('<translation for="L1"><text for="L1">追寻光 &amp; 光</text></translation>');
    // 译文只出现一次（挪走，不是复制）
    expect(out.split("追寻光").length - 1).toBe(1);
    // 时间轴与音节原样保留
    expect(out).toContain('<span begin="00:10.000" end="00:11.000">Seek</span>');
    expect(out).toContain('dur="00:20.000"');
  });

  test("幂等：已适配的文档再跑一次不变", () => {
    const once = adaptTtmlTranslations(TTML);
    expect(adaptTtmlTranslations(once)).toBe(once);
  });

  test("没有行内翻译时原样返回（不注入空 translations）", () => {
    const plain = TTML.replace(/<span ttm:role="x-translation"[^>]*>[^<]*<\/span>/, "");
    expect(adaptTtmlTranslations(plain)).toBe(plain);
  });
});
