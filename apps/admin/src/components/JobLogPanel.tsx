"use client";

// 转码任务内联日志面板（2026-12-19 从抽屉迁移；日志存储沿用 ADR-0031）。
// 展开行即拉一次（after=0）；任务未终结时按 1.5s 增量轮询（seq 未变服务端回 tail=null），
// 任务终结或收起（组件卸载）即停——收起后不产生后台请求。
import { Empty, Typography } from "antd";
import { useEffect, useRef, useState } from "react";

export interface JobLogPanelProps {
  jobId: string;
  /** 任务是否未终结（决定是否继续增量轮询） */
  active: boolean;
}

const POLL_MS = 1_500;
/** 距底部小于该值视为「跟随最新」；用户向上翻后不强行拉回 */
const STICK_THRESHOLD_PX = 24;

export function JobLogPanel({ jobId, active }: JobLogPanelProps) {
  const [tail, setTail] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const stickRef = useRef(true);
  /** 已加载的任务 id 与版本号：同一任务因 active 变化重跑时保持增量，不闪白 */
  const loadedJobRef = useRef<string | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    let stopped = false;
    const reset = loadedJobRef.current !== jobId;
    loadedJobRef.current = jobId;
    if (reset) {
      seqRef.current = 0;
      setTail("");
    }
    setError(null);
    setLoading(reset);

    const pull = async (fromZero: boolean): Promise<void> => {
      try {
        const res = await fetch(`/api/admin/jobs/${jobId}/logs?after=${fromZero ? 0 : seqRef.current}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
          throw new Error(body?.error?.message ?? `请求失败（HTTP ${res.status}）`);
        }
        const data = (await res.json()) as { seq: number; tail: string | null };
        if (stopped) return;
        seqRef.current = data.seq;
        if (data.tail != null) setTail(data.tail);
        setError(null);
      } catch (e) {
        if (!stopped) setError(e instanceof Error ? e.message : "日志读取失败");
      } finally {
        if (!stopped) setLoading(false);
      }
    };

    void pull(reset);
    const timer = active ? setInterval(() => void pull(false), POLL_MS) : null;
    return () => {
      stopped = true;
      if (timer) clearInterval(timer);
    };
  }, [jobId, active]);

  // 跟随最新：只有用户本就贴着底部时才自动滚动
  useEffect(() => {
    const el = preRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [tail]);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {error && (
        <Typography.Text type="danger" style={{ fontSize: 12 }}>
          {error}
        </Typography.Text>
      )}
      {tail ? (
        <pre
          ref={preRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < STICK_THRESHOLD_PX;
          }}
          style={{
            height: 280,
            margin: 0,
            overflow: "auto",
            padding: 12,
            borderRadius: 8,
            background: "#0b1020",
            color: "#d6deeb",
            fontSize: 12,
            lineHeight: 1.5,
            whiteSpace: "pre-wrap",
            wordBreak: "break-all",
          }}
        >
          {tail}
        </pre>
      ) : (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          style={{ padding: "16px 0" }}
          description={loading ? "加载中…" : "暂无日志"}
        />
      )}
    </div>
  );
}
