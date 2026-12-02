// 生命周期 Hook 事件注册表与执行环境单测（ADR-0027）
// 只测纯函数：事件 / 模块校验、payload 构造、环境清洗、输出截断；DB 与子进程在 runner 运行期验证。
import { describe, expect, it } from "bun:test";
import { CreateHookRequest, UpdateHookRequest } from "@openvod/contracts";
import { HOOK_LIMITS } from "@openvod/shared";
import {
  buildMediaEventPayload,
  buildMockPayload,
  buildTranscodePayload,
  buildUploadPayload,
  buildUserPayload,
  HOOK_EVENT_META,
  hookEventsForModule,
  validateHookEvents,
} from "../src/events";
import { buildHookEnv, hookRuntimeSpec, truncateOutput } from "../src/runner";

describe("validateHookEvents", () => {
  it("同一模块多选合法", () => {
    expect(validateHookEvents(["transcode.started", "transcode.completed"])).toBeNull();
  });

  it("跨模块拒绝", () => {
    expect(validateHookEvents(["transcode.completed", "media.upload.completed"])).toContain("同一模块");
    expect(validateHookEvents(["user.created", "media.deleted"])).toContain("同一模块");
    expect(validateHookEvents(["user.created", "user.deleted"])).toBeNull();
  });

  it("为空 / 重复 / 未知事件拒绝", () => {
    expect(validateHookEvents([])).toContain("至少");
    expect(validateHookEvents(["media.deleted", "media.deleted"])).toContain("重复");
    expect(validateHookEvents(["nope"])).toContain("未知");
  });

  it("菜单覆盖媒资 / 转码 / 用户三个模块", () => {
    expect(hookEventsForModule("transcode")).toHaveLength(4);
    expect(hookEventsForModule("media")).toHaveLength(11);
    expect(hookEventsForModule("user")).toHaveLength(4);
    expect(HOOK_EVENT_META["media.upload.aborted"].inFirstVersion).toBe(true);
    expect(HOOK_EVENT_META["media.deleted"].inFirstVersion).toBe(true);
    expect(HOOK_EVENT_META["transcode.cancelled"].inFirstVersion).toBe(true);
  });
});

describe("请求契约", () => {
  it("PATCH 未传字段不补默认值（避免开关只改 enabled 时重置超时 / 身份）", () => {
    expect(UpdateHookRequest.parse({ enabled: false })).toEqual({ enabled: false });
  });

  it("创建时补默认值", () => {
    const parsed = CreateHookRequest.parse({
      name: "上传通知",
      events: ["media.upload.completed"],
      script: "echo hi",
    });
    expect(parsed.run_as).toBe("CURRENT");
    expect(parsed.runtime).toBe("BASH");
    expect(parsed.timeout_ms).toBe(HOOK_LIMITS.timeoutMs);
    expect(parsed.sort_order).toBe(0);
    expect(parsed.enabled).toBe(true);
  });

  it("跨模块事件拒绝", () => {
    const parsed = CreateHookRequest.safeParse({
      name: "跨模块",
      events: ["media.upload.completed", "transcode.completed"],
      script: "echo hi",
    });
    expect(parsed.success).toBe(false);
  });
});

describe("payload 构造", () => {  it("上传成功带稳定去重键与 size", () => {
    const payload = buildUploadPayload({
      event: "media.upload.completed",
      mediaId: "00001234",
      title: "发布会",
      mediaType: "VIDEO",
      sourceKey: "original/00001234.mp4",
      size: 123,
      eventId: "evt_test",
      occurredAt: "2026-12-02T10:00:00.000Z",
    });
    expect(payload.event_id).toBe("evt_test");
    expect(payload.dedupe_key).toBe("media.upload.completed:00001234");
    expect(payload.upload).toEqual({
      filename: "发布会",
      source_key: "original/00001234.mp4",
      size: 123,
    });
    expect(payload.media?.type).toBe("VIDEO");
  });

  it("上传失败带 error；上传开始不提供 size", () => {
    const payload = buildUploadPayload({
      event: "media.upload.failed",
      mediaId: "00001234",
      title: "发布会",
      mediaType: "VIDEO",
      sourceKey: "original/00001234.mp4",
      error: "对象存储写入失败",
    });
    expect(payload.error).toBe("对象存储写入失败");
    expect(payload.upload?.size).toBeUndefined();
    expect(payload.dedupe_key).toBeUndefined();
  });

  it("转码完成带产物前缀、变体与加密标记", () => {
    const payload = buildTranscodePayload({
      event: "transcode.completed",
      jobId: "job_1",
      jobStatus: "DONE",
      mediaId: "00001234",
      mediaTitle: "发布会",
      mediaType: "VIDEO",
      templateId: "tpl_1",
      templateName: "720p",
      attempt: 2,
      outputPrefix: "proceed/00001234/tpl_1",
      variants: [{ name: "720p", width: 1280, height: 720, files: 3 }],
      encrypted: true,
    });
    expect(payload.dedupe_key).toBe("transcode.completed:job_1");
    expect(payload.transcode?.attempt).toBe(2);
    expect(payload.output).toEqual({
      prefix: "proceed/00001234/tpl_1",
      variants: [{ name: "720p", width: 1280, height: 720, files: 3 }],
      encrypted: true,
    });
  });

  it("媒资更新带变更字段，元数据只带摘要", () => {
    const updated = buildMediaEventPayload({
      event: "media.updated",
      mediaId: "00001234",
      title: "发布会",
      mediaType: "VIDEO",
      sourceKey: "original/00001234.mp4",
      changes: ["title", "tags"],
    });
    expect(updated.changes).toEqual(["title", "tags"]);
    expect(updated.upload?.source_key).toBe("original/00001234.mp4");

    const metadata = buildMediaEventPayload({
      event: "media.metadata.ready",
      mediaId: "00001234",
      title: "发布会",
      mediaType: "VIDEO",
      metadata: {
        probe_key: "metadata/00001234/probe.json",
        duration_ms: 123456,
        width: 1920,
        height: 1080,
        video_codec: "h264",
      },
    });
    expect(metadata.metadata?.duration_ms).toBe(123456);
    expect(metadata.metadata?.width).toBe(1920);
    expect(metadata.transcode).toBeUndefined();
  });

  it("用户事件不带口令，只带用户摘要", () => {
    const payload = buildUserPayload({
      event: "user.updated",
      userId: "u1",
      username: "alice",
      displayName: "Alice",
      status: "ACTIVE",
      maxConcurrentSessions: 2,
      concurrencyMode: "limit",
      changes: ["status"],
      revokedSessions: 3,
    });
    expect(payload.user).toEqual({
      id: "u1",
      username: "alice",
      display_name: "Alice",
      status: "ACTIVE",
      max_concurrent_sessions: 2,
      concurrency_mode: "limit",
      revoked_sessions: 3,
    });
    expect(payload.changes).toEqual(["status"]);
    expect(JSON.stringify(payload)).not.toContain("password");
  });

  it("每个事件都有可用的 mock payload", () => {
    for (const event of Object.keys(HOOK_EVENT_META) as Array<keyof typeof HOOK_EVENT_META>) {
      const payload = buildMockPayload(event);
      expect(payload.event).toBe(event);
      expect(payload.version).toBe(1);
      expect(payload.event_id).toBeTruthy();
    }
  });
});

describe("运行时", () => {
  it("Bash：hook.sh + bash --noprofile --norc", () => {
    expect(hookRuntimeSpec("BASH")).toEqual({
      fileName: "hook.sh",
      command: "bash",
      args: ["--noprofile", "--norc"],
    });
  });

  it("Bun：hook.ts + bun run", () => {
    expect(hookRuntimeSpec("BUN")).toEqual({
      fileName: "hook.ts",
      command: "bun",
      args: ["run"],
    });
  });
});

describe("执行环境", () => {  it("只包含 PATH / HOME / LANG / TZ 与 OPENVOD_*，不继承其它变量", () => {
    process.env.OPENVOD_TEST_SECRET = "should-not-leak";
    const payload = buildUploadPayload({
      event: "media.upload.started",
      mediaId: "m1",
      title: "标题",
      mediaType: "AUDIO",
      sourceKey: "original/m1.mp3",
    });
    const env = buildHookEnv(payload, "/tmp/hook-home");
    expect(env.HOME).toBe("/tmp/hook-home");
    expect(env.OPENVOD_EVENT).toBe("media.upload.started");
    expect(env.OPENVOD_EVENT_NAME).toBe("上传开始");
    expect(env.OPENVOD_MEDIA_ID).toBe("m1");
    expect(env.OPENVOD_MEDIA_TYPE).toBe("AUDIO");
    expect(env.OPENVOD_SOURCE_SIZE).toBe("");
    expect(env.OPENVOD_JOB_ID).toBe("");
    expect(env.OPENVOD_CHANGES).toBe("");
    expect(env.OPENVOD_USER_ID).toBe("");
    expect(env.OPENVOD_REVOKED_SESSIONS).toBe("");
    expect(env.OPENVOD_PAYLOAD).toBe(JSON.stringify(payload));
    expect(env.OPENVOD_TEST_SECRET).toBeUndefined();
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.MASTER_KEYS).toBeUndefined();
    delete process.env.OPENVOD_TEST_SECRET;
  });
});

describe("truncateOutput", () => {
  it("短输出原样返回", () => {
    expect(truncateOutput("ok", 10)).toBe("ok");
  });

  it("按字节截断，不劈裂多字节字符", () => {
    const text = "aaa中";
    const out = truncateOutput(text, 4);
    expect(out).toBe("aaa");
    expect(out).not.toContain("\uFFFD");
  });

  it("默认上限为 8 KiB", () => {
    const out = truncateOutput("x".repeat(HOOK_LIMITS.outputBytes + 100));
    expect(Buffer.byteLength(out, "utf8")).toBeLessThanOrEqual(HOOK_LIMITS.outputBytes);
  });
});
