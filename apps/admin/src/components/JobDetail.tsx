"use client";

// 转码任务展开行（2026-12-19）：详情摘要 + 详细时间线 + 阶段流向 + 下方内联日志。
// 所有状态（含已完成 / 失败 / 已取消）都可展开；日志只在展开时挂载与拉取。
import { ACTIVE_JOB_STATUSES } from "@openvod/contracts";
import { Space, Tooltip, Typography, theme } from "antd";
import { useMemo } from "react";
import {
  buildJobTimeline,
  formatStageDuration,
  stageColor,
  stageLabel,
  TERMINAL_LABELS,
  type JobTimelineInput,
} from "@/lib/job-timeline";
import { JobLogPanel } from "./JobLogPanel";
import { JobTimeline } from "./JobTimeline";

export interface JobDetailJob extends JobTimelineInput {
  id: string;
  template_name: string | null;
  attempts: number;
  last_error: string | null;
}

const ACTIVE = new Set<string>(ACTIVE_JOB_STATUSES);

function parseTime(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? null : ms;
}

function formatDateTime(ms: number | null): string {
  if (ms == null) return "—";
  return new Date(ms).toLocaleString("zh-CN", { hour12: false });
}

function formatClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("zh-CN", { hour12: false });
}

export function JobDetail({ job, now }: { job: JobDetailJob; now: number }) {
  const { token } = theme.useToken();
  const model = useMemo(() => buildJobTimeline(job, now), [job, now]);
  const active = ACTIVE.has(job.status);
  const createdMs = parseTime(job.created_at);
  const startedMs = parseTime(job.started_at);
  const finishedMs = parseTime(job.finished_at);

  const terminalColor =
    model.terminal?.status === "FAILED"
      ? token.colorError
      : model.terminal?.status === "CANCELLED"
        ? token.colorTextTertiary
        : token.colorSuccess;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <Space wrap size={[16, 4]}>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">任务</Typography.Text>{" "}
          <Typography.Text code>{job.id}</Typography.Text>
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">模板</Typography.Text> {job.template_name ?? "—"}
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">尝试</Typography.Text> {job.attempts}
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">创建</Typography.Text> {formatDateTime(createdMs)}
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">开始</Typography.Text> {formatDateTime(startedMs)}
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">完成</Typography.Text> {formatDateTime(finishedMs)}
        </span>
        <span style={{ fontSize: 12 }}>
          <Typography.Text type="secondary">总耗时</Typography.Text> {formatStageDuration(model.totalMs)}
        </span>
      </Space>

      {job.last_error && (
        <Typography.Text type="danger" style={{ fontSize: 12 }}>
          失败原因：{job.last_error}
        </Typography.Text>
      )}

      <JobTimeline job={job} now={now} variant="detail" />

      <div>
        <Typography.Text strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>
          阶段流向
        </Typography.Text>
        <Space wrap size={[6, 6]}>
          {model.stages.map((stage) => {
            const dot = stageColor(stage, { error: token.colorError, muted: token.colorTextTertiary });
            return (
              <Tooltip key={stage.key} title={`开始 ${formatClock(stage.startMs)}`}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    padding: "2px 8px",
                    borderRadius: 4,
                    background: token.colorFillTertiary,
                    fontSize: 12,
                  }}
                >
                  <span style={{ width: 6, height: 6, borderRadius: 3, background: dot }} />
                  <span>{stageLabel(stage)}</span>
                </span>
              </Tooltip>
            );
          })}
          {model.terminal && (
            <span
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: "2px 8px",
                borderRadius: 4,
                background: token.colorFillTertiary,
                fontSize: 12,
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 3, background: terminalColor }} />
              <span>
                {TERMINAL_LABELS[model.terminal.status]}
                {model.terminal.atMs != null ? ` ${formatClock(model.terminal.atMs)}` : ""}
              </span>
            </span>
          )}
        </Space>
      </div>

      <div>
        <Typography.Text strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>
          日志
        </Typography.Text>
        <JobLogPanel jobId={job.id} active={active} />
      </div>
    </div>
  );
}
