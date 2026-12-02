// AI 提示词回归：只给事件 / 变量 / bash 骨架，不绑定 webhook 或固定命令
import { describe, expect, it } from "bun:test";
import { buildHookPrompt } from "../src/lib/hook-prompt";

describe("buildHookPrompt", () => {
  it("只给 shell 与变量，不假设 webhook", () => {
    const text = buildHookPrompt({ events: ["media.upload.completed"] });
    expect(text).toContain("media.upload.completed");
    expect(text).toContain("OPENVOD_MEDIA_ID");
    expect(text).toContain("OPENVOD_EVENT_NAME");
    expect(text).toContain("#!/usr/bin/env bash");
    expect(text).toContain("python3");
    expect(text.toLowerCase()).not.toContain("webhook");
    expect(text).not.toContain("curl --fail");
  });

  it("Bun 运行时输出 Node.js 骨架", () => {
    const text = buildHookPrompt({
      events: ["media.upload.completed"],
      runtime: "BUN",
    });
    expect(text).toContain("Node.js（Bun 运行时）");
    expect(text).toContain("Bun.stdin.text()");
    expect(text).toContain("process.env.OPENVOD_MEDIA_ID");
    expect(text).not.toContain("#!/usr/bin/env bash");
  });

  it("多事件取变量并集", () => {
    const text = buildHookPrompt({
      events: ["transcode.started", "transcode.completed"],
    });
    expect(text).toContain("OPENVOD_JOB_ID");
    expect(text).toContain("OPENVOD_OUTPUT_PREFIX");
  });

  it("空事件抛错", () => {
    expect(() => buildHookPrompt({ events: [] })).toThrow();
  });
});
