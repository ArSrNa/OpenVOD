// 转码任务时间线模型单测（2026-12-19）：从开始处理起算（不含排队等待）/ 每段耗时 / 实时延展 / 终态 / 旧任务兼容。
import { describe, expect, it } from "bun:test";
import {
  buildJobTimeline,
  formatStageDuration,
  formatTimelineTick,
  stageLabel,
  type JobTimelineInput,
} from "../src/lib/job-timeline";

const BASE_MS = Date.UTC(2026, 11, 19, 0, 0, 0);
const t = (sec: number) => new Date(BASE_MS + sec * 1000).toISOString();

const base: JobTimelineInput = {
  status: "QUEUED",
  created_at: t(0),
  started_at: null,
  probing_at: null,
  downloading_at: null,
  encoding_at: null,
  packaging_at: null,
  finished_at: null,
  progress: null,
};

describe("buildJobTimeline", () => {
  it("进行中：各阶段耗时按时间戳切分，当前阶段用 now 实时延展，不含排队等待", () => {
    const job: JobTimelineInput = {
      ...base,
      status: "ENCODING",
      started_at: t(1),
      probing_at: t(1),
      downloading_at: t(2),
      encoding_at: t(4),
      progress: 45,
    };
    const model = buildJobTimeline(job, Date.parse(t(44)));
    expect(model.stages.map((s) => s.key)).toEqual(["PROBING", "DOWNLOADING", "ENCODING"]);
    expect(model.stages.map((s) => s.durationMs)).toEqual([1000, 2000, 40000]);
    expect(model.stages.slice(0, -1).map((s) => s.state)).toEqual(["done", "done"]);
    expect(model.stages.at(-1)?.state).toBe("active");
    expect(model.stages.at(-1)?.progress).toBe(45);
    expect(stageLabel(model.stages.at(-1)!)).toBe("转码中 40 s · 45%");
    expect(model.totalMs).toBe(43000);
    expect(model.terminal).toBeNull();

    // 时钟推进 2 秒：当前阶段实时变长
    const later = buildJobTimeline(job, Date.parse(t(46)));
    expect(later.stages.at(-1)?.durationMs).toBe(42000);
    expect(later.totalMs).toBe(45000);
  });

  it("已完成：五段静态耗时（不含排队），终态带完成时间", () => {
    const job: JobTimelineInput = {
      ...base,
      status: "DONE",
      started_at: t(1),
      probing_at: t(1),
      downloading_at: t(2),
      encoding_at: t(4),
      packaging_at: t(34),
      finished_at: t(39),
    };
    const model = buildJobTimeline(job, 0);
    expect(model.stages.map((s) => s.key)).toEqual([
      "PROBING",
      "DOWNLOADING",
      "ENCODING",
      "PACKAGING",
    ]);
    expect(model.stages.map((s) => s.durationMs)).toEqual([1000, 2000, 30000, 5000]);
    expect(model.stages.map((s) => s.state)).toEqual(["done", "done", "done", "done"]);
    expect(stageLabel(model.stages[1]!)).toBe("拉取原片 2 s");
    expect(stageLabel(model.stages[2]!)).toBe("转码中 30 s");
    expect(stageLabel(model.stages[3]!)).toBe("上传封装 5 s");
    expect(model.totalMs).toBe(38000);
    expect(model.terminal).toEqual({ status: "DONE", atMs: Date.parse(t(39)) });
  });

  it("失败：停在失败阶段并标记 failed", () => {
    const job: JobTimelineInput = {
      ...base,
      status: "FAILED",
      started_at: t(1),
      probing_at: t(1),
      downloading_at: t(2),
      encoding_at: t(4),
      finished_at: t(20),
    };
    const model = buildJobTimeline(job, 0);
    expect(model.stages.map((s) => s.key)).toEqual(["PROBING", "DOWNLOADING", "ENCODING"]);
    expect(model.stages.at(-1)?.state).toBe("failed");
    expect(model.stages.at(-1)?.durationMs).toBe(16000);
    expect(stageLabel(model.stages.at(-1)!)).toBe("转码中 16 s");
    expect(model.totalMs).toBe(19000);
    expect(model.terminal).toEqual({ status: "FAILED", atMs: Date.parse(t(20)) });
  });

  it("排队中取消：时间线为空，只保留取消状态", () => {
    const job: JobTimelineInput = { ...base, status: "CANCELLED", finished_at: t(5) };
    const model = buildJobTimeline(job, 0);
    expect(model.stages).toEqual([]);
    expect(model.totalMs).toBe(0);
    expect(model.terminal?.status).toBe("CANCELLED");
  });

  it("排队中：不进入时间线", () => {
    const job: JobTimelineInput = { ...base, status: "QUEUED" };
    const model = buildJobTimeline(job, Date.parse(t(7)));
    expect(model.stages).toEqual([]);
    expect(model.totalMs).toBe(0);
    expect(model.terminal).toBeNull();
  });

  it("旧任务（无阶段时间戳）：退化为单段执行，不编造分段", () => {
    const job: JobTimelineInput = {
      ...base,
      status: "DONE",
      started_at: t(5),
      finished_at: t(25),
    };
    const model = buildJobTimeline(job, 0);
    expect(model.stages.map((s) => s.key)).toEqual(["LEGACY"]);
    expect(model.stages.map((s) => s.durationMs)).toEqual([20000]);
    expect(stageLabel(model.stages[0]!)).toBe("执行 20 s");
    expect(model.terminal?.status).toBe("DONE");
  });

  it("时钟偏差：终点早于起点时耗时为 0，不出现负数", () => {
    const job: JobTimelineInput = {
      ...base,
      status: "ENCODING",
      started_at: t(1),
      probing_at: t(1),
      downloading_at: t(2),
      encoding_at: t(4),
      progress: 10,
    };
    const model = buildJobTimeline(job, Date.parse(t(2)));
    expect(model.stages.every((s) => s.durationMs >= 0)).toBe(true);
    expect(model.stages.at(-1)?.durationMs).toBe(0);
  });
});

describe("格式化", () => {
  it("阶段耗时文案", () => {
    expect(formatStageDuration(2000)).toBe("2 s");
    expect(formatStageDuration(400)).toBe("0.4 s");
    expect(formatStageDuration(30000)).toBe("30 s");
    expect(formatStageDuration(90000)).toBe("1 min 30 s");
  });

  it("刻度文案", () => {
    expect(formatTimelineTick(0)).toBe("0s");
    expect(formatTimelineTick(30)).toBe("30s");
    expect(formatTimelineTick(90)).toBe("1.5m");
    expect(formatTimelineTick(3600)).toBe("1h");
  });
});
