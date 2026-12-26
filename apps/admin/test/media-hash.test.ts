// 服务端内容哈希工具单测：流式读取（分块）与校验规则。
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import type { StorageAdapter } from "@openvod/storage";
import { hashStorageObject, normalizeContentHash } from "../src/lib/media-hash";

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(c);
      controller.close();
    },
  });
}

describe("hashStorageObject", () => {
  it("分块流式累加结果与 Node crypto 一致", async () => {
    const data = new Uint8Array(8192);
    for (let i = 0; i < data.length; i++) data[i] = i & 0xff;
    const chunks = [data.subarray(0, 100), data.subarray(100, 4096), data.subarray(4096)];
    const storage = {
      getStream: async () => streamOf(chunks),
    } as unknown as StorageAdapter;
    const expected = createHash("sha256").update(data).digest("hex");
    expect(await hashStorageObject(storage, "original/00000001.mp4")).toBe(expected);
  });
});

describe("normalizeContentHash", () => {
  it("缺失 / 空白返回 null；合法 64 位 hex 归一为小写", () => {
    expect(normalizeContentHash(undefined)).toBeNull();
    expect(normalizeContentHash("")).toBeNull();
    expect(normalizeContentHash("   ")).toBeNull();
    const upper = "A".repeat(64);
    expect(normalizeContentHash(upper)).toBe("a".repeat(64));
  });

  it("形状非法返回 null", () => {
    expect(normalizeContentHash("abc")).toBeNull();
    expect(normalizeContentHash("g".repeat(64))).toBeNull();
    expect(normalizeContentHash("a".repeat(63))).toBeNull();
    expect(normalizeContentHash("a".repeat(65))).toBeNull();
  });
});
