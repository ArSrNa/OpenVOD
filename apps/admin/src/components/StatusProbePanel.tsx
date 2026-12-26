"use client";

// 状态探测（ADR-0031）：分发端 / Worker 当前状态、延迟、近 24 小时可用率与逐次探测方块。
// 开关写入系统设置 status_probe_enabled；数据来自 GET/POST /api/admin/status-probe。
import { ReloadOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { ProCard } from "@ant-design/pro-components";
import {
  StatusProbeResponse,
  type StatusProbeResponse as StatusProbeData,
  type StatusProbeSample,
  type StatusProbeState,
} from "@openvod/contracts";
import { Alert, Button, Descriptions, Space, Spin, Switch, Tag, Tooltip, Typography } from "antd";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

const ERROR_TEXT: Record<string, string> = {
  timeout: "探测超时",
  unreachable: "无法连接",
  http_error: "响应异常",
  invalid_response: "响应异常",
  not_configured: "未配置分发端公开地址",
  no_heartbeat: "尚未检测到 Worker",
  stale: "Worker 长时间未响应",
};

function errorText(code: string | null): string {
  if (!code) return "—";
  return ERROR_TEXT[code] ?? "探测失败";
}

function fmtAxisTime(ms: number): string {
  return new Date(ms).toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleString("zh-CN", {
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function fmtRelative(ms: number, now: number): string {
  const diff = Math.max(0, now - ms);
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return `${Math.floor(diff / 86_400_000)} 天前`;
}

function statusTag(status: StatusProbeState, enabled: boolean): ReactNode {
  if (!enabled) return <Tag>未开启</Tag>;
  switch (status) {
    case "ok":
      return <Tag color="success">正常</Tag>;
    case "down":
      return <Tag color="error">不可用</Tag>;
    case "unsupported":
      return <Tag color="warning">不支持</Tag>;
    default:
      return <Tag>等待探测</Tag>;
  }
}

function uptimePercent(samples: StatusProbeSample[], now: number): number | null {
  const cutoff = now - 24 * 3_600_000;
  const recent = samples.filter((s) => s.at >= cutoff);
  if (!recent.length) return null;
  const ok = recent.filter((s) => s.ok).length;
  return (ok / recent.length) * 100;
}

/** 每行 50 格 × 4 行覆盖最近 24 小时，每格固定对应一个时间槽 */
const HISTORY_ROW_MAX_BLOCKS = 50;
const HISTORY_SPAN_MS = 24 * 3_600_000;
const HISTORY_ROWS = 4;
/** 每行覆盖 6 小时：最近 24 小时拆成 4 行 */
const HISTORY_ROW_MS = HISTORY_SPAN_MS / HISTORY_ROWS;
const HISTORY_SLOT_MS = HISTORY_ROW_MS / HISTORY_ROW_MAX_BLOCKS;
const BLOCK_SIZE = 9;
const BLOCK_GAP = 2;

/** 行按时间倒序（第 1 行最近 6 小时），行内最新在前；同一时间槽多次探测取最新一条 */
export function buildHistorySlots(
  samples: StatusProbeSample[],
  now: number,
): Array<Array<StatusProbeSample | null>> {
  const cutoff = now - HISTORY_SPAN_MS;
  const slots: Array<Array<StatusProbeSample | null>> = Array.from(
    { length: HISTORY_ROWS },
    () => Array.from({ length: HISTORY_ROW_MAX_BLOCKS }, () => null),
  );
  const recent = samples
    .filter((s) => s.at >= cutoff && s.at <= now + 60_000)
    .sort((a, b) => a.at - b.at);
  for (const sample of recent) {
    const ago = Math.max(0, now - sample.at);
    const row = Math.min(HISTORY_ROWS - 1, Math.floor(ago / HISTORY_ROW_MS));
    const rowEnd = now - row * HISTORY_ROW_MS;
    const slot = Math.min(
      HISTORY_ROW_MAX_BLOCKS - 1,
      Math.max(0, Math.floor((rowEnd - sample.at) / HISTORY_SLOT_MS)),
    );
    slots[row][slot] = sample;
  }
  return slots;
}

function HistoryBlocks({
  samples,
  now,
}: {
  samples: StatusProbeSample[];
  now: number;
}) {
  const rowSlots = buildHistorySlots(samples, now);
  const rowAxis = rowSlots.map((_, row) => {
    const end = now - row * HISTORY_ROW_MS;
    const start = end - HISTORY_ROW_MS;
    return {
      label: fmtAxisTime(start),
      tip: `${fmtTime(start)} ~ ${fmtTime(end)}`,
    };
  });
  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "max-content max-content", rowGap: 4, columnGap: 8 }}>
        {rowSlots.map((slots, row) => {
          const axis = rowAxis[row];
          return (
            <div key={row} style={{ display: "contents" }}>
              <Tooltip title={axis.tip}>
                <div
                  style={{
                    height: BLOCK_SIZE,
                    lineHeight: `${BLOCK_SIZE}px`,
                    fontSize: 11,
                    textAlign: "right",
                    whiteSpace: "nowrap",
                    color: "rgba(128, 128, 128, 0.85)",
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {axis.label}
                </div>
              </Tooltip>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: `repeat(${HISTORY_ROW_MAX_BLOCKS}, ${BLOCK_SIZE}px)`,
                  gap: BLOCK_GAP,
                }}
              >
                {slots.map((sample, index) => {
                  if (!sample) {
                    return (
                      <Tooltip key={`empty-${index}`} title="未探测">
                        <div
                          style={{
                            width: BLOCK_SIZE,
                            height: BLOCK_SIZE,
                            borderRadius: 2,
                            background: "rgba(128, 128, 128, 0.22)",
                          }}
                        />
                      </Tooltip>
                    );
                  }
                  const detail = sample.ok
                    ? sample.latency_ms !== null
                      ? `正常 · ${sample.latency_ms} ms`
                      : "正常"
                    : `不可用 · ${errorText(sample.error)}`;
                  return (
                    <Tooltip
                      key={`${sample.at}-${index}`}
                      title={`${fmtTime(sample.at)} · ${detail}`}
                    >
                      <div
                        style={{
                          width: BLOCK_SIZE,
                          height: BLOCK_SIZE,
                          borderRadius: 2,
                          background: sample.ok ? "#52c41a" : "#ff4d4f",
                        }}
                      />
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <div
        style={{
          display: "flex",
          gap: 12,
          marginTop: 8,
          fontSize: 11,
          color: "rgba(128, 128, 128, 0.85)",
        }}
      >
        {[
          { color: "#52c41a", label: "正常" },
          { color: "#ff4d4f", label: "不可用" },
          { color: "rgba(128, 128, 128, 0.22)", label: "未探测" },
        ].map((item) => (
          <span key={item.label} style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <span
              style={{
                width: 8,
                height: 8,
                borderRadius: 2,
                background: item.color,
                display: "inline-block",
              }}
            />
            {item.label}
          </span>
        ))}
      </div>
    </div>
  );
}

function TimeText({ ms, now }: { ms: number | null | undefined; now: number }) {
  if (!ms) return <>—</>;
  return (
    <Space size={4}>
      <span>{fmtRelative(ms, now)}</span>
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {fmtTime(ms)}
      </Typography.Text>
    </Space>
  );
}

function LatestCard({
  loading,
  children,
}: {
  loading: boolean;
  children: ReactNode;
}) {
  return (
    <ProCard bordered loading={loading} style={{ height: "100%" }}>
      {children}
    </ProCard>
  );
}

export function StatusProbePanel() {
  const router = useRouter();
  const [data, setData] = useState<StatusProbeData | null>(null);
  const [revision, setRevision] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [probing, setProbing] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const mounted = useRef(true);

  const fetchStatus = useCallback(async (): Promise<void> => {
    const res = await fetch("/api/admin/status-probe", { cache: "no-store" });
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(body?.error?.message ?? `加载状态失败（HTTP ${res.status}）`);
    const parsed = StatusProbeResponse.safeParse(body);
    if (!parsed.success) throw new Error("状态数据格式异常，请刷新重试");
    if (mounted.current) setData(parsed.data);
  }, [router]);

  const fetchSettings = useCallback(async (): Promise<void> => {
    const res = await fetch("/api/admin/settings?group=probe", { cache: "no-store" });
    if (res.status === 401) {
      router.push("/login");
      return;
    }
    const body = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(body?.fields) || typeof body?.revision !== "string") {
      throw new Error(body?.error?.message ?? "加载状态探测设置失败");
    }
    if (mounted.current) setRevision(body.revision);
  }, [router]);

  const loadAll = useCallback(async () => {
    setError("");
    try {
      await Promise.all([fetchStatus(), fetchSettings()]);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [fetchSettings, fetchStatus]);

  useEffect(() => {
    mounted.current = true;
    void loadAll();
    return () => {
      mounted.current = false;
    };
  }, [loadAll]);

  // 页面打开期间每 15 秒刷新一次当前状态；关闭页面即停
  useEffect(() => {
    if (!data?.enabled) return;
    const timer = setInterval(() => {
      void fetchStatus().catch(() => { });
    }, 15_000);
    return () => clearInterval(timer);
  }, [data?.enabled, fetchStatus]);

  const probeNow = async () => {
    setProbing(true);
    setError("");
    try {
      const res = await fetch("/api/admin/status-probe", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error?.message ?? "立即探测失败");
      const parsed = StatusProbeResponse.safeParse(body);
      if (!parsed.success) throw new Error("状态数据格式异常");
      if (mounted.current) setData(parsed.data);
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "立即探测失败");
    } finally {
      if (mounted.current) setProbing(false);
    }
  };

  const toggle = async (checked: boolean) => {
    if (!revision) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          group: "probe",
          revision,
          values: { status_probe_enabled: checked ? "true" : "false" },
        }),
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409) {
        throw new Error("设置已被其他管理员修改，请刷新后重试");
      }
      if (!res.ok || !body || typeof body.revision !== "string") {
        throw new Error(body?.error?.message ?? "保存状态探测开关失败");
      }
      setRevision(body.revision);
      if (checked) {
        // 开启后立即探测一次，页面不用等下一轮
        await probeNow();
      } else {
        await fetchStatus();
      }
      setSaved(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      if (mounted.current) setSaving(false);
    }
  };

  const now = Date.now();
  const enabled = data?.enabled ?? false;
  const deliveryUptime = data ? uptimePercent(data.history.delivery, now) : null;
  const workerUptime = data ? uptimePercent(data.history.worker, now) : null;

  return (
    <Space direction="vertical" size={16} style={{ width: "100%" }}>
      <ProCard
        title="状态探测"
        bordered
        extra={
          <Space wrap>
            <Link href="/settings/probe">探测设置</Link>
            <Space size={8}>
              <Typography.Text>开启</Typography.Text>
              <Switch
                checked={enabled}
                onChange={(v) => void toggle(v)}
                loading={saving}
                disabled={loading || !revision}
              />
            </Space>
            <Button
              icon={<ThunderboltOutlined />}
              onClick={() => void probeNow()}
              loading={probing}
              disabled={!enabled || saving}
            >
              立即探测
            </Button>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => {
                setLoading(true);
                void loadAll();
              }}
              loading={loading}
            >
              刷新
            </Button>
          </Space>
        }
      >
        {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 16 }} />}
        {saved && <Alert type="success" showIcon message="设置已保存" style={{ marginBottom: 16 }} />}
        {data && !enabled && (
          <Alert
            type="info"
            showIcon
            message="状态探测未开启"
            description="开启后检查分发端与 Worker 是否可达，并记录近 24 小时状态。"
            style={{ marginBottom: 16 }}
          />
        )}
        {loading && !data ? (
          <div style={{ padding: 48, textAlign: "center" }}>
            <Spin />
          </div>
        ) : data ? (
          <Space direction="vertical" size={16} style={{ width: "100%" }}>
            <LatestCard loading={false}>
              <div className={enabled ? "probe-service-row" : undefined}>
                <div>
                  <Typography.Title level={5} style={{ marginTop: 0 }}>
                    分发端 {statusTag(data.delivery.status, enabled)}
                  </Typography.Title>
                  <Descriptions
                    column={1}
                    size="small"
                    items={[
                      { key: "latency", label: "延迟", children: data.delivery.latency_ms !== null ? `${data.delivery.latency_ms} ms` : "—" },
                      { key: "checked", label: "最近探测", children: <TimeText ms={data.delivery.checked_at} now={now} /> },
                      { key: "uptime", label: "近 24 小时可用率", children: deliveryUptime === null ? "暂无数据" : `${deliveryUptime.toFixed(1)}%` },
                      { key: "error", label: "失败原因", children: errorText(data.delivery.error) },
                    ]}
                  />
                </div>
                {enabled && (
                  <div className="probe-service-history">
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      探测历史
                    </Typography.Text>
                    <div style={{ marginTop: 8 }}>
                      <HistoryBlocks
                        samples={data.history.delivery}
                        now={now}
                      />
                    </div>
                  </div>
                )}
              </div>
            </LatestCard>
            <LatestCard loading={false}>
              <div className={enabled && data.worker.supported ? "probe-service-row" : undefined}>
                <div>
                  <Typography.Title level={5} style={{ marginTop: 0 }}>
                    Worker {statusTag(data.worker.status, enabled)}
                  </Typography.Title>
                  {!data.worker.supported ? (
                    <Typography.Text type="secondary">仅常驻轮询模式支持探测 Worker</Typography.Text>
                  ) : (
                    <Descriptions
                      column={1}
                      size="small"
                      items={[
                        { key: "last_seen", label: "最近在线", children: <TimeText ms={data.worker.last_seen_at} now={now} /> },
                        { key: "uptime", label: "近 24 小时可用率", children: workerUptime === null ? "暂无数据" : `${workerUptime.toFixed(1)}%` },
                        { key: "checked", label: "最近探测", children: <TimeText ms={data.worker.checked_at} now={now} /> },
                        { key: "error", label: "失败原因", children: errorText(data.worker.error) },
                      ]}
                    />
                  )}
                </div>
                {enabled && data.worker.supported && (
                  <div className="probe-service-history">
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                      探测历史
                    </Typography.Text>
                    <div style={{ marginTop: 8 }}>
                      <HistoryBlocks
                        samples={data.history.worker}
                        now={now}
                      />
                    </div>
                  </div>
                )}
              </div>
            </LatestCard>
          </Space>
        ) : null}
      </ProCard>
    </Space>
  );
}
