// 自定义元数据编辑器行转换单测
import { describe, expect, it } from "bun:test";
import {
  emptyCustomMetadataRow,
  rowsFromCustomMetadata,
  rowsToCustomMetadata,
} from "../src/lib/custom-metadata-fields";

describe("自定义元数据行编辑", () => {
  it("现有 key-value → 行；空对象保留一行空输入", () => {
    expect(rowsFromCustomMetadata({ 作者: "张三", 年份: "2026" })).toEqual([
      { key: "作者", value: "张三" },
      { key: "年份", value: "2026" },
    ]);
    expect(rowsFromCustomMetadata({})).toEqual([emptyCustomMetadataRow()]);
  });

  it("行 → 对象：忽略完全空白行，键去首尾空白，值原样保留", () => {
    expect(
      rowsToCustomMetadata([
        { key: " 作者 ", value: "张三" },
        { key: "", value: "  " },
        { key: "备注", value: " 有空格 " },
      ]),
    ).toEqual({ ok: true, data: { 作者: "张三", 备注: " 有空格 " } });
    expect(rowsToCustomMetadata([{ key: "", value: "" }])).toEqual({ ok: true, data: {} });
  });

  it("非法输入报错：空键 / 重复键 / 超长", () => {
    expect(rowsToCustomMetadata([{ key: "", value: "x" }])).toEqual({
      ok: false,
      message: "自定义元数据的键不能为空",
    });
    expect(
      rowsToCustomMetadata([
        { key: "a", value: "1" },
        { key: " a ", value: "2" },
      ]),
    ).toEqual({ ok: false, message: "自定义元数据的键重复：a" });
    expect(rowsToCustomMetadata([{ key: "k".repeat(65), value: "x" }]).ok).toBe(false);
    expect(rowsToCustomMetadata([{ key: "k", value: "x".repeat(513) }]).ok).toBe(false);
  });
});
