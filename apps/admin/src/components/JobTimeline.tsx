"use client";

// 转码任务时间线（2026-12-19）：统一使用 react-av-timeline 的 TraceWaterfall（lanes 瀑布时间线）。
// 每个阶段独占一行、垂直铺开（探测源信息 → 拉取原片 → 转码中 → 上传封装，不含排队等待），
// 行内条形按该阶段起止时间定位；进行中阶段由本地时钟实时延展。
// 不同阶段使用不同颜色区分；配色取 antd token 注入 --wf-*，跟随浅色 / 深色切换
// （与 PreviewTimeline 同一套变量）；缩放用组件原生 zoom + 容器横向滚动（overflow 保持默认 auto）。
import "react-av-timeline/dist/index.css";
import { TraceWaterfall, type TimelineClip } from "react-av-timeline";
import { Slider, Typography, theme } from "antd";
import { memo, useMemo, useState, type CSSProperties } from "react";
import { useResolvedTheme } from "@/lib/theme";
import {
  buildJobTimeline,
  formatStageDuration,
  formatTimelineTick,
  stageColor,
  stageLabel,
  type JobTimelineInput,
} from "@/lib/job-timeline";

export interface JobTimelineProps {
  job: JobTimelineInput;
  /** 本地时钟：进行中任务每秒推进；已终结任务传 0（按 finished_at 展示） */
  now: number;
  variant?: "row" | "detail";
}

function JobTimelineImpl({ job, now, variant = "row" }: JobTimelineProps) {
  const { token } = theme.useToken();
  const isDark = useResolvedTheme() === "dark";
  const model = useMemo(() => buildJobTimeline(job, now), [job, now]);
  /** 缩放倍数：1x = 贴合容器；大于 1x 画布变宽，可横向滚动查看 */
  const [zoom, setZoom] = useState(1);

  const clips = useMemo<TimelineClip[]>(
    () =>
      model.stages.map((stage, index) => ({
        id: stage.key,
        name: stage.label,
        label: stageLabel(stage),
        index,
        start: Math.max(0, (stage.startMs - model.originMs) / 1000),
        duration: Math.max(stage.durationMs / 1000, 0.001),
        color: stageColor(stage, { error: token.colorError, muted: token.colorTextTertiary }),
        meta: { 阶段: stage.label, 耗时: formatStageDuration(stage.durationMs) },
      })),
    [model, token.colorError, token.colorPrimary, token.colorTextTertiary],
  );

  const tracks = useMemo(
    () => model.stages.map((stage, index) => ({ index, name: stage.label })),
    [model.stages],
  );

  // 原生缩放：时间轴全长固定，zoom > 1 时画布超出容器宽度，出现横向滚动条可拖拽/滚动调整位置
  const totalSeconds = model.totalMs / 1000;
  const fullDuration = Math.max(totalSeconds, 0.5);

  const themeVars = useMemo(
    () =>
      ({
        "--wf-bg": token.colorBgContainer,
        "--wf-sub": token.colorFillTertiary,
        "--wf-hover": token.colorFillSecondary,
        "--wf-border": token.colorBorderSecondary,
        "--wf-text": token.colorText,
        "--wf-muted": token.colorTextSecondary,
        "--wf-grid": token.colorSplit,
        "--wf-clip-1": token.colorPrimary,
        "--wf-active": token.colorPrimary,
        "--wf-cursor": token.colorError,
        "--wf-dim": isDark ? "rgba(0, 0, 0, 0.45)" : "rgba(31, 36, 48, 0.28)",
        "--wf-scroll": isDark ? "rgba(231, 234, 243, 0.2)" : "rgba(31, 36, 48, 0.22)",
        "--wf-scroll-hover": isDark ? "rgba(231, 234, 243, 0.38)" : "rgba(31, 36, 48, 0.4)",
      }) as CSSProperties,
    [token, isDark],
  );

  const detail = variant === "detail";
  const rowHeight = detail ? 30 : 28;
  // 高度 = 刻度栏(30) + 阶段行数 × 行高 + 底部留白（预留横向滚动条高度，避免滚动条挤出纵向滚动条导致闪烁）
  const chartHeight = 30 + Math.max(model.stages.length, 1) * rowHeight + 16;

  return (
    <div className="job-timeline" style={{ width: "100%", minWidth: 0 }}>
      {detail && (
        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12, whiteSpace: "nowrap" }}>
            缩放
          </Typography.Text>
          <Slider
            min={1}
            max={8}
            step={0.5}
            value={zoom}
            onChange={setZoom}
            tooltip={{ formatter: (v) => `${v}x` }}
            style={{ flex: 1, margin: "0 6px" }}
          />
          <Typography.Text type="secondary" style={{ fontSize: 12, width: 36, textAlign: "right" }}>
            {zoom}x
          </Typography.Text>
        </div>
      )}
      <TraceWaterfall
        clips={clips}
        tracks={tracks}
        layout="lanes"
        viewStart={0}
        viewDuration={fullDuration}
        currentTime={totalSeconds}
        formatTime={formatTimelineTick}
        fixedPlayhead={false}
        playheadPosition={0.5}
        zoom={zoom}
        labelWidth={detail ? 108 : 96}
        minLabelWidth={64}
        resizableLabel={false}
        rowHeight={rowHeight}
        height={chartHeight}
        showSearch={false}
        showZoom={false}
        showDetail={false}
        emptyText="尚未开始"
        labels={{
          empty: "尚未开始",
          track: "阶段",
          lanesColumn: "阶段",
          sequenceColumn: "阶段",
        }}
        style={themeVars}
      />
    </div>
  );
}

export const JobTimeline = memo(JobTimelineImpl);
