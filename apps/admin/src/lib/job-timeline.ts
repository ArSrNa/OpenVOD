// 转码任务时间线模型（2026-12-19）：把任务状态机 + 各阶段起点换算成可渲染的阶段段（纯函数，可单测）。
// 时间线从开始处理算起（探测源信息 → 拉取原片 → 转码中 → 上传封装 → 终态），不含排队等待。
// 进行中任务的当前阶段用本地时钟 now 实时延展；旧任务没有阶段时间戳时回退为「执行」单段。
import { ACTIVE_JOB_STATUSES } from "@openvod/contracts";

export type JobStageKey = "PROBING" | "DOWNLOADING" | "ENCODING" | "PACKAGING";
export type JobTerminalStatus = "DONE" | "FAILED" | "CANCELLED";
export type JobTimelineState = "done" | "active" | "failed" | "cancelled";

export interface JobTimelineInput {
  status: string;
  created_at: string;
  started_at: string | null;
  probing_at: string | null;
  downloading_at: string | null;
  encoding_at: string | null;
  packaging_at: string | null;
  finished_at: string | null;
  progress: number | null;
}

export interface JobTimelineStage {
  key: JobStageKey | "LEGACY";
  /** 阶段对应的任务状态（旧任务为当前任务状态） */
  status: string;
  /** 阶段基础名（不含耗时） */
  label: string;
  startMs: number;
  endMs: number;
  durationMs: number;
  state: JobTimelineState;
  /** 仅进行中阶段有值（拉取 / 转码进度百分比） */
  progress: number | null;
}

export interface JobTimelineModel {
  originMs: number;
  /** 当前时间线末端（进行中 = now，已终结 = 完成时间） */
  cursorMs: number;
  totalMs: number;
  stages: JobTimelineStage[];
  terminal: { status: JobTerminalStatus; atMs: number | null } | null;
}

const ACTIVE = new Set<string>(ACTIVE_JOB_STATUSES);

/** 已完成阶段展示用的阶段名 */
const STAGE_LABELS: Record<JobStageKey, string> = {
  PROBING: "探测源信息",
  DOWNLOADING: "拉取原片",
  ENCODING: "转码中",
  PACKAGING: "上传封装",
};

/** 进行中阶段的阶段名（与状态标签一致） */
const ACTIVE_STAGE_LABELS: Record<JobStageKey, string> = {
  PROBING: "探测中",
  DOWNLOADING: "拉取原片",
  ENCODING: "转码中",
  PACKAGING: "上传封装",
};

export const TERMINAL_LABELS: Record<JobTerminalStatus, string> = {
  DONE: "完成",
  FAILED: "失败",
  CANCELLED: "已取消",
};

/** 各阶段独立配色：时间线条形与展开行「阶段流向」共用，保持颜色一致 */
export const STAGE_COLORS: Record<string, string> = {
  PROBING: "#7c3aed",
  DOWNLOADING: "#0284c7",
  ENCODING: "#d97706",
  PACKAGING: "#0d9488",
  LEGACY: "#6366f1",
};

/** 阶段指示色：正常阶段按阶段配色，失败 / 取消用错误色 / 弱化色（与时间线一致） */
export function stageColor(
  stage: Pick<JobTimelineStage, "key" | "state">,
  colors: { error: string; muted: string },
): string {
  if (stage.state === "failed") return colors.error;
  if (stage.state === "cancelled") return colors.muted;
  return STAGE_COLORS[stage.key] ?? colors.muted;
}

function parseTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

/** 阶段耗时文案：10 秒内带一位小数（去掉 .0），分钟级显示「x min y s」 */
export function formatStageDuration(ms: number): string {
  const sec = Math.max(0, ms) / 1000;
  if (sec < 10) return `${sec.toFixed(1).replace(/\.0$/, "")} s`;
  if (sec < 60) return `${Math.round(sec)} s`;
  const minutes = Math.floor(sec / 60);
  const seconds = Math.round(sec % 60);
  return seconds ? `${minutes} min ${seconds} s` : `${minutes} min`;
}

/** 阶段在时间线片段上的展示文案（阶段名 + 耗时；进行中附加进度） */
export function stageLabel(stage: JobTimelineStage): string {
  if (stage.key === "LEGACY") {
    return `${stage.state === "active" ? "执行中" : "执行"} ${formatStageDuration(stage.durationMs)}`;
  }
  const base = stage.state === "active" ? ACTIVE_STAGE_LABELS[stage.key] : STAGE_LABELS[stage.key];
  const pct = stage.state === "active" && stage.progress != null ? ` · ${stage.progress}%` : "";
  return `${base} ${formatStageDuration(stage.durationMs)}${pct}`;
}

/** 刻度文案：秒 / 分 / 时 */
export function formatTimelineTick(seconds: number): string {
  const sec = Math.max(0, seconds);
  if (sec < 60) return `${Math.round(sec)}s`;
  if (sec < 3600) return `${(sec / 60).toFixed(sec < 600 ? 1 : 0).replace(/\.0$/, "")}m`;
  return `${(sec / 3600).toFixed(1).replace(/\.0$/, "")}h`;
}

export function buildJobTimeline(job: JobTimelineInput, now: number): JobTimelineModel {
  const createdRaw = parseTime(job.created_at);
  // 已终结任务传入 now=0（静态展示，避免每秒重渲染）：用 created_at 兜底无效时间
  const clockNow = now > 0 ? now : (createdRaw ?? 0);
  const createdMs = createdRaw ?? clockNow;
  const startedMs = parseTime(job.started_at);
  const probingMs = parseTime(job.probing_at);
  const downloadingMs = parseTime(job.downloading_at);
  const encodingMs = parseTime(job.encoding_at);
  const packagingMs = parseTime(job.packaging_at);
  const finishedMs = parseTime(job.finished_at);

  const active = ACTIVE.has(job.status);
  const terminalStatus: JobTerminalStatus | null =
    job.status === "DONE" || job.status === "FAILED" || job.status === "CANCELLED" ? job.status : null;
  const endMs = Math.max(
    createdMs,
    terminalStatus ? (finishedMs ?? clockNow) : active ? clockNow : (finishedMs ?? clockNow),
  );

  const hasStageMarks =
    probingMs != null || downloadingMs != null || encodingMs != null || packagingMs != null;

  const stages: JobTimelineStage[] = [];

  // 旧任务（无阶段时间戳、但有 started_at）：只有「执行」一段，不编造阶段耗时
  if (job.status !== "QUEUED" && !hasStageMarks && startedMs != null) {
    const start = startedMs;
    const state: JobTimelineState =
      terminalStatus === "FAILED"
        ? "failed"
        : terminalStatus === "CANCELLED"
          ? "cancelled"
          : active
            ? "active"
            : "done";
    stages.push({
      key: "LEGACY",
      status: job.status,
      label: "执行",
      startMs: start,
      endMs: Math.max(start, endMs),
      durationMs: Math.max(0, endMs - start),
      state,
      progress: state === "active" ? job.progress : null,
    });
  } else if (job.status !== "QUEUED" || hasStageMarks) {
    const currentKey: JobStageKey | null =
      active && job.status !== "QUEUED" ? (job.status as JobStageKey) : null;
    const defs: Array<{ key: JobStageKey; start: number | null }> = [
      // 认领即写 probing_at；缺失时回退 started_at（兼容刚升级的在途任务）
      { key: "PROBING", start: probingMs ?? startedMs },
      { key: "DOWNLOADING", start: downloadingMs },
      { key: "ENCODING", start: encodingMs },
      { key: "PACKAGING", start: packagingMs },
    ];

    let prevStart: number | null = null;
    for (const def of defs) {
      let start = def.start;
      if (start == null && def.key === currentKey) start = prevStart ?? startedMs ?? clockNow;
      if (start == null) break;
      if (prevStart != null) start = Math.max(prevStart, start);
      prevStart = start;
      stages.push({
        key: def.key,
        status: def.key,
        label: STAGE_LABELS[def.key],
        startMs: start,
        endMs: start,
        durationMs: 0,
        state: "done",
        progress: null,
      });
    }

    if (stages.length) {
      const last = stages[stages.length - 1]!;
      if (active) {
        last.state = "active";
        last.progress = job.progress;
      } else if (terminalStatus === "FAILED") {
        last.state = "failed";
      } else if (terminalStatus === "CANCELLED") {
        last.state = "cancelled";
      }
      // 各段终点 = 下一段起点；末段终点 = 任务结束时间（进行中 = now）
      for (let i = 0; i < stages.length - 1; i++) {
        stages[i]!.endMs = stages[i + 1]!.startMs;
      }
      last.endMs = Math.max(last.startMs, endMs);
      for (const stage of stages) {
        stage.durationMs = Math.max(0, stage.endMs - stage.startMs);
      }
    }
  }

  const lastEnd = stages.length ? stages[stages.length - 1]!.endMs : null;
  const originMs = stages.length ? stages[0]!.startMs : createdMs;
  const cursorMs = Math.max(originMs, lastEnd ?? originMs);
  return {
    originMs,
    cursorMs,
    totalMs: stages.length ? cursorMs - originMs : 0,
    stages,
    terminal: terminalStatus ? { status: terminalStatus, atMs: finishedMs } : null,
  };
}
