import { describe, expect, test } from "bun:test";
import { STORAGE_KEYS } from "@openvod/shared";
import type { StorageAdapter } from "@openvod/storage";
import {
  createStorageJobLogWriter,
  deleteJobLog,
  parseStoredJobLog,
  readJobLog,
} from "@openvod/transcode-runner/log-store";

class MemoryStorage {
  objects = new Map<string, string>();
  puts = 0;
  deleted: string[] = [];

  async put(key: string, data: string | Uint8Array): Promise<void> {
    this.objects.set(key, typeof data === "string" ? data : new TextDecoder().decode(data));
    this.puts += 1;
  }
  async get(key: string): Promise<Uint8Array> {
    const value = this.objects.get(key);
    if (value === undefined) throw new Error("NoSuchKey");
    return new TextEncoder().encode(value);
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
    this.deleted.push(key);
  }
  asAdapter(): StorageAdapter {
    return this as unknown as StorageAdapter;
  }
}

describe("转码日志 S3 对象存储（ADR-0031）", () => {
  test("写入器覆盖写 logs/{jobId}.json，seq 单调递增", async () => {
    const mem = new MemoryStorage();
    let clock = 1000;
    const writer = createStorageJobLogWriter(mem.asAdapter(), "job-1", { now: () => clock });
    const seq1 = await writer.write("第一段");
    clock = 2000;
    const seq2 = await writer.write("第二段");

    expect(seq2).toBeGreaterThan(seq1);
    const stored = await readJobLog(mem.asAdapter(), "job-1");
    expect(stored).toEqual({ seq: seq2, tail: "第二段", updated_at: 2000 });
    expect([...mem.objects.keys()]).toEqual([STORAGE_KEYS.jobLog("job-1")]);
    expect(seq1).toBeGreaterThanOrEqual(1000);
  });

  test("重新认领后从旧对象续上 seq，管理端游标不会回退", async () => {
    const mem = new MemoryStorage();
    const first = createStorageJobLogWriter(mem.asAdapter(), "job-2", { now: () => 5000 });
    const oldSeq = await first.write("旧日志");

    // 新进程时钟回拨也不会生成比旧 seq 更小的版本
    const second = createStorageJobLogWriter(mem.asAdapter(), "job-2", { now: () => 10 });
    const newSeq = await second.write("重试日志");
    expect(newSeq).toBe(oldSeq + 1);
    expect((await readJobLog(mem.asAdapter(), "job-2"))?.tail).toBe("重试日志");
  });

  test("对象不存在 / 内容损坏按无日志处理", async () => {
    const mem = new MemoryStorage();
    expect(await readJobLog(mem.asAdapter(), "missing")).toBeNull();
    expect(parseStoredJobLog("not-json")).toBeNull();
    expect(parseStoredJobLog(JSON.stringify({ seq: 1 }))).toBeNull();
    expect(parseStoredJobLog(JSON.stringify({ seq: 3, tail: "ok", updated_at: 9 }))).toEqual({
      seq: 3,
      tail: "ok",
      updated_at: 9,
    });
  });

  test("删除日志对象走 logs/{jobId}.json", async () => {
    const mem = new MemoryStorage();
    const writer = createStorageJobLogWriter(mem.asAdapter(), "job-3");
    await writer.write("tail");
    await deleteJobLog(mem.asAdapter(), "job-3");
    expect(mem.deleted).toEqual([STORAGE_KEYS.jobLog("job-3")]);
    expect(await readJobLog(mem.asAdapter(), "job-3")).toBeNull();
  });
});
