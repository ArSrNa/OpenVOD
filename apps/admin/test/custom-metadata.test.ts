// 自定义元数据投影纯函数单测（spec.md §8.3 / ADR-0016）
// 覆盖：标签解析容错、稀疏投影（空项删除）、白名单外扩展键保留、描述 / 标签归一化。
import { describe, expect, it } from "bun:test";
import { MediaCustomMetadataMap } from "@openvod/contracts";
import {
  CustomMetadataError,
  mergeCustomData,
  normalizeMediaCustomMetadata,
  parseMediaCustomMetadata,
  parseMediaTags,
  serializeCustomData,
  withMediaCustomMetadata,
} from "../src/lib/custom-metadata";

describe("parseMediaTags", () => {
  it("非数组 / 非法元素 → 空数组或仅保留合法项", () => {
    expect(parseMediaTags(null)).toEqual([]);
    expect(parseMediaTags(undefined)).toEqual([]);
    expect(parseMediaTags("4K")).toEqual([]);
    expect(parseMediaTags({ a: 1 })).toEqual([]);
    expect(parseMediaTags(["4K", 42, null, " 科幻 ", ""])).toEqual(["4K", "科幻"]);
  });
});

describe("mergeCustomData", () => {
  it("三项齐全：写入稀疏投影（保留分类快照）", () => {
    const out = mergeCustomData(null, {
      category: { id: "cabc123", name: "科幻", path: "电影 / 科幻" },
      description: "  简介  ",
      tags: [" 4K ", "4K", "科幻", " "],
    });
    expect(out).toEqual({
      category: { id: "cabc123", name: "科幻", path: "电影 / 科幻" },
      description: "简介",
      tags: ["4K", "科幻"],
    });
  });

  it("空项不出现在投影里（空描述 / 空标签 / 无分类）", () => {
    expect(mergeCustomData(null, { category: null, description: "  ", tags: [] })).toEqual({});
    expect(
      mergeCustomData({ description: "旧描述", tags: ["旧"] }, {
        category: null,
        description: null,
        tags: [],
      }),
    ).toEqual({});
  });

  it("白名单外的扩展键原样保留（不被一次元数据保存抹掉）", () => {
    const out = mergeCustomData(
      { internal_note: "运维备注", owner: "ops", description: "旧" },
      { category: null, description: "新", tags: ["4K"] },
    );
    expect(out).toEqual({ internal_note: "运维备注", owner: "ops", description: "新", tags: ["4K"] });
  });

  it("既有值非对象（脏数据）→ 视为空对象，不抛错", () => {
    expect(mergeCustomData("oops", { category: null, description: null, tags: [] })).toEqual({});
    expect(mergeCustomData(["a"], { category: null, description: "x", tags: [] })).toEqual({
      description: "x",
    });
  });
});

describe("serializeCustomData", () => {
  it("导出 2 空格缩进 JSON（metadata/{id}/custom.json 内容）", () => {
    expect(serializeCustomData({ tags: ["4K"] })).toBe('{\n  "tags": [\n    "4K"\n  ]\n}');
  });
});

describe("独立自定义元数据（key-value）", () => {
  it("与分类 / 描述 / 标签独立读写：写 key-value 不动三项，重算三项保留 key-value", () => {
    const base = { category: { id: "cabc123", name: "科幻", path: "电影 / 科幻" }, tags: ["4K"] };
    const withMeta = withMediaCustomMetadata(base, { director: "张三", year: "2026" });
    expect(withMeta).toEqual({
      category: { id: "cabc123", name: "科幻", path: "电影 / 科幻" },
      tags: ["4K"],
      custom_metadata: { director: "张三", year: "2026" },
    });
    expect(parseMediaCustomMetadata(withMeta)).toEqual({ director: "张三", year: "2026" });

    // 重算分类 / 描述 / 标签时保留独立自定义元数据
    const recomputed = mergeCustomData(withMeta, { category: null, description: "新描述", tags: [] });
    expect(recomputed).toEqual({
      custom_metadata: { director: "张三", year: "2026" },
      description: "新描述",
    });
  });

  it("空对象删除键（稀疏），脏数据读取为 {}", () => {
    expect(withMediaCustomMetadata({ description: "保留", custom_metadata: { a: "1" } }, {})).toEqual({
      description: "保留",
    });
    expect(parseMediaCustomMetadata(null)).toEqual({});
    expect(parseMediaCustomMetadata("oops")).toEqual({});
    expect(parseMediaCustomMetadata({ custom_metadata: ["a"] })).toEqual({});
    expect(parseMediaCustomMetadata({ custom_metadata: { a: 1, b: "ok", " c ": "v" } })).toEqual({
      b: "ok",
      c: "v",
    });
  });

  it("归一化校验：键去空白、空键 / 重复键 / 超长报错", () => {
    expect(normalizeMediaCustomMetadata({ " 作者 ": "张三", 版本: "v1" })).toEqual({
      作者: "张三",
      版本: "v1",
    });
    expect(() => normalizeMediaCustomMetadata({ "   ": "x" })).toThrow(CustomMetadataError);
    expect(() => normalizeMediaCustomMetadata({ " a ": "x", a: "y" })).toThrow(CustomMetadataError);
    expect(() => normalizeMediaCustomMetadata({ ["k".repeat(65)]: "x" })).toThrow(CustomMetadataError);
    expect(() => normalizeMediaCustomMetadata({ k: "x".repeat(513) })).toThrow(CustomMetadataError);
  });

  it("PATCH 契约校验：key 不能为空 / 重复 / 超限，value 必须字符串且 ≤512", () => {
    expect(MediaCustomMetadataMap.safeParse({ 作者: "张三" }).success).toBe(true);
    expect(MediaCustomMetadataMap.safeParse({ " ": "x" }).success).toBe(false);
    expect(MediaCustomMetadataMap.safeParse({ " a": "x", a: "y" }).success).toBe(false);
    expect(MediaCustomMetadataMap.safeParse({ k: "x".repeat(513) }).success).toBe(false);
    expect(MediaCustomMetadataMap.safeParse({ ["k".repeat(65)]: "x" }).success).toBe(false);
    const many: Record<string, string> = {};
    for (let i = 0; i < 51; i++) many[`k${i}`] = "v";
    expect(MediaCustomMetadataMap.safeParse(many).success).toBe(false);
  });
});
