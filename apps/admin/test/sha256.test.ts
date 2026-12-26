// 增量 SHA-256 与浏览器端文件哈希单测：对照已知向量与 Node crypto，
// 覆盖分块边界、进度回调、取消信号。
import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { computeFileSha256 } from "../src/lib/file-hash";
import { Sha256, sha256Hex } from "../src/lib/sha256";

function nodeSha256(data: Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function bytesFrom(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("Sha256（增量实现）", () => {
  it("标准向量：空串 / abc / 多块长串", () => {
    expect(sha256Hex(new Uint8Array())).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sha256Hex(bytesFrom("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    const twoBlock = bytesFrom("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq");
    expect(sha256Hex(twoBlock)).toBe(
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    );
  });

  it("任意切块（含 63/64/65 字节边界）与 Node crypto 一致", () => {
    const data = new Uint8Array(10_000);
    for (let i = 0; i < data.length; i++) data[i] = (i * 31 + 7) & 0xff;
    const expected = nodeSha256(data);
    for (const split of [1, 55, 56, 63, 64, 65, 1000]) {
      const h = new Sha256();
      for (let off = 0; off < data.length; off += split) {
        h.update(data.subarray(off, Math.min(off + split, data.length)));
      }
      expect(h.digestHex()).toBe(expected);
    }
  });

  it("完成后禁止继续写入 / 重复取摘要", () => {
    const h = new Sha256();
    h.update(bytesFrom("abc"));
    h.digestHex();
    expect(() => h.update(bytesFrom("x"))).toThrow();
    expect(() => h.digestHex()).toThrow();
  });
});

describe("computeFileSha256（分块读文件）", () => {
  it("File 内容哈希与 Node crypto 一致，并上报进度 100%", async () => {
    const text = "hello openvod 哈希";
    const file = new File([text], "a.mp4");
    const progress: number[] = [];
    const hash = await computeFileSha256(file, {
      onProgress: (_loaded, pct) => progress.push(pct),
    });
    expect(hash).toBe(nodeSha256(bytesFrom(text)));
    expect(progress.at(-1)).toBe(100);
  });

  it("取消信号已触发时拒绝计算", async () => {
    const controller = new AbortController();
    controller.abort();
    const file = new File([new Uint8Array(10)], "a.mp4");
    await expect(computeFileSha256(file, { signal: controller.signal })).rejects.toThrow();
  });
});
