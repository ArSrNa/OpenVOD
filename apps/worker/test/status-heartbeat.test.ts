import { describe, expect, test } from "bun:test";
import { STORAGE_KEYS } from "@openvod/shared";
import type { StorageAdapter } from "@openvod/storage";
import { createWorkerHeartbeat } from "../src/status-heartbeat";

class HeartbeatStorage {
  puts: Array<{ key: string; body: string; contentType?: string }> = [];
  fail = false;

  async put(key: string, body: string, contentType?: string): Promise<void> {
    if (this.fail) throw new Error("storage down");
    this.puts.push({ key, body, contentType });
  }
  asAdapter(): StorageAdapter {
    return this as unknown as StorageAdapter;
  }
}

describe("常驻 Worker 心跳（ADR-0031）", () => {
  test("开关关闭时不写对象", async () => {
    const mem = new HeartbeatStorage();
    const hb = createWorkerHeartbeat({
      getStorage: () => mem.asAdapter(),
      isEnabled: async () => false,
      now: () => 1234,
    });
    expect(await hb.beat()).toBe(false);
    expect(mem.puts).toHaveLength(0);
  });

  test("开关开启时写 status/heartbeat/worker.json", async () => {
    const mem = new HeartbeatStorage();
    const hb = createWorkerHeartbeat({
      getStorage: () => mem.asAdapter(),
      isEnabled: async () => true,
      now: () => 987654,
    });
    expect(await hb.beat()).toBe(true);
    expect(mem.puts).toEqual([
      {
        key: STORAGE_KEYS.statusWorkerHeartbeat,
        body: JSON.stringify({ last_seen: 987654, mode: "resident" }),
        contentType: "application/json",
      },
    ]);
  });

  test("写入失败回调错误且不影响后续", async () => {
    const mem = new HeartbeatStorage();
    mem.fail = true;
    const errors: string[] = [];
    const hb = createWorkerHeartbeat({
      getStorage: () => mem.asAdapter(),
      isEnabled: async () => true,
      onError: (e) => errors.push(e.message),
    });
    expect(await hb.beat()).toBe(false);
    expect(errors).toEqual(["storage down"]);
    mem.fail = false;
    expect(await hb.beat()).toBe(true);
  });

  test("start / stop 可反复调用不抛错", () => {
    const mem = new HeartbeatStorage();
    const hb = createWorkerHeartbeat({
      getStorage: () => mem.asAdapter(),
      isEnabled: async () => false,
      intervalMs: 1000,
    });
    hb.start();
    hb.start();
    hb.stop();
    hb.stop();
  });
});
