"use client";

// 转码任务页（/jobs，M2；ADR-0008 队列 + ADR-0014 模板快照；2026-12-19 任务时间线）：
// 列表来自 transcode_jobs，表格只展示基础信息；展开某一行后查看详情摘要、瀑布时间线
// （react-av-timeline 的 TraceWaterfall：排队 → 探测源信息 → 拉取原片 → 转码中 → 上传封装 →
// 完成 / 失败 / 取消）、阶段流向与下方日志；进行中的任务默认展开，已完成 / 失败 / 已取消也可展开。
// 操作：取消（立即打断，spec.md §5.1）/ 重启（失败 / 已取消重新入队）/ 删除（仅终结态，支持勾选批量）；
// 实时性走 SSE（/api/admin/jobs/stream，spec.md §2.1）：客户端零轮询，服务端仅在快照变化时推全量，
// 进行中任务的当前阶段耗时用本地时钟每秒重算，不产生请求。
import { DeleteOutlined, ReloadOutlined, ThunderboltOutlined } from "@ant-design/icons";
import { ProCard } from "@ant-design/pro-components";
import { ACTIVE_JOB_STATUSES } from "@openvod/contracts";
import { App, Button, Empty, Space, Table, Tag, Tooltip, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { jobActionState } from "@/lib/job-actions";
import { useCallback, useEffect, useRef, useState } from "react";
import { JobDetail } from "./JobDetail";
import { useTableBodyHeight } from "./tableScroll";

interface JobItem {
  id: string;
  media_id: string;
  media_title: string | null;
  status: string;
  template_id: string | null;
  template_name: string | null;
  attempts: number;
  /** 当前阶段进度（0–100；拉取源片 / 转码阶段有意义，其余为 null） */
  progress: number | null;
  /** 分发端是否持有有效租约（执行中）；未认领 / worker 失联时为 false */
  lease_active: boolean;
  /** 取消请求时间（有值 = 已提交取消，等待 worker 中断） */
  cancel_requested_at: string | null;
  last_error: string | null;
  created_at: string;
  started_at: string | null;
  /** 各阶段起点（任务时间线；旧任务为 null） */
  probing_at: string | null;
  downloading_at: string | null;
  encoding_at: string | null;
  packaging_at: string | null;
  finished_at: string | null;
}

const STATUS_META: Record<string, { color: string; label: string }> = {
  QUEUED: { color: "default", label: "排队中" },
  PROBING: { color: "processing", label: "探测中" },
  DOWNLOADING: { color: "processing", label: "拉取源片中" },
  ENCODING: { color: "processing", label: "转码中" },
  PACKAGING: { color: "processing", label: "封装上传中" },
  DONE: { color: "success", label: "完成" },
  FAILED: { color: "error", label: "失败" },
  CANCELLED: { color: "default", label: "已取消" },
};

const ACTIVE = new Set<string>(ACTIVE_JOB_STATUSES);

/** SSE 连接状态：网络类断线浏览器自动重连；HTTP 非 200（如会话过期）会永久关闭，需人工刷新 */
type ConnState = "connecting" | "live" | "error" | "closed";

const CONN_META: Record<ConnState, { color: string; label: string }> = {
  connecting: { color: "default", label: "连接中…" },
  live: { color: "success", label: "实时推送中" },
  error: { color: "warning", label: "连接中断，自动重连中…" },
  closed: { color: "error", label: "连接已断开（会话可能过期），请刷新页面" },
};

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("zh-CN", { hour12: false });
}

/** 耗时（开始 → 完成；未完成则显示已耗时，now 由本地时钟每秒推进） */
function duration(item: JobItem, now: number): string {
  if (!item.started_at) return "—";
  const start = new Date(item.started_at).getTime();
  const end = item.finished_at ? new Date(item.finished_at).getTime() : now;
  const sec = Math.max(0, Math.round((end - start) / 1000));
  if (sec < 60) return `${sec} s`;
  return `${Math.floor(sec / 60)} min ${sec % 60} s`;
}

export function JobsManager() {
  // 表格滚动约定（spec.md §3.0）
  const tableRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useTableBodyHeight(tableRef);
  const [items, setItems] = useState<JobItem[]>([]);
  const [loading, setLoading] = useState(true); // 首帧快照到达前
  const [conn, setConn] = useState<ConnState>("connecting");
  const [reconnect, setReconnect] = useState(0); // 手动刷新 = 重建 SSE 连接（服务端随即回放最新快照）
  const [now, setNow] = useState(() => Date.now()); // 驱动进行中任务的时间线 / 耗时重算，不发请求
  const [selectedIds, setSelectedIds] = useState<string[]>([]); // 勾选的任务（仅终结态可选）
  const [expandedKeys, setExpandedKeys] = useState<string[]>([]);
  /** 已自动展开过的进行中任务：用户手动收起后不再被 SSE 刷新反复拉开；任务终结 / 重启后重新允许 */
  const autoExpandedRef = useRef<Set<string>>(new Set());
  /** 没有进行中任务时，自动展开第一个已完成任务的标记（只自动做一次，用户收起后不再强行展开） */
  const autoExpandedFirstRef = useRef(false);

  // SSE：连上即收到全量快照（event: jobs），之后仅在服务端观察到变化时收帧；断线自动重连
  useEffect(() => {
    setConn("connecting");
    const es = new EventSource("/api/admin/jobs/stream");
    const onJobs = (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data as string) as { items?: JobItem[] };
        setItems(data.items ?? []);
        setLoading(false);
        setConn("live");
      } catch {
        // 单帧坏数据忽略：下一帧是全量覆盖，可自愈
      }
    };
    es.addEventListener("jobs", onJobs);
    es.onopen = () => setConn("live");
    // 网络类错误 → readyState=CONNECTING，浏览器按 retry 自动重连（重连即重新校验会话）；
    // HTTP 非 200（如 401）→ readyState=CLOSED，浏览器不再重试，提示人工刷新
    es.onerror = () => setConn(es.readyState === EventSource.CLOSED ? "closed" : "error");
    return () => {
      es.removeEventListener("jobs", onJobs);
      es.close();
    };
  }, [reconnect]);

  // 存在未终结任务时用本地时钟每秒重算（纯展示，零网络请求）
  const hasActive = items.some((i) => ACTIVE.has(i.status));
  useEffect(() => {
    if (!hasActive) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [hasActive]);

  // 默认展开正在进行的任务（每个任务只自动展开一次，用户手动收起后不再强行展开）；
  // 若当前没有进行中任务（都已完成 / 失败 / 取消），默认展开列表第一个任务；
  // 已消失的任务从展开列表移除，任务终结后清掉自动展开标记，重启后再次变成进行中时重新展开
  useEffect(() => {
    const alive = new Map(items.map((i) => [i.id, i]));
    const seen = autoExpandedRef.current;
    for (const id of [...seen]) {
      const item = alive.get(id);
      if (!item || !ACTIVE.has(item.status)) seen.delete(id);
    }
    const autoIds: string[] = [];
    for (const item of items) {
      if (ACTIVE.has(item.status) && !seen.has(item.id)) {
        seen.add(item.id);
        autoIds.push(item.id);
      }
    }
    const anyActive = items.some((i) => ACTIVE.has(i.status));
    if (anyActive) {
      // 已有进行中任务时由进行中任务承担默认展开，不再额外展开第一个已完成任务
      autoExpandedFirstRef.current = true;
    } else if (items.length > 0 && !autoExpandedFirstRef.current) {
      autoExpandedFirstRef.current = true;
      autoIds.push(items[0]!.id);
    }
    setExpandedKeys((prev) => {
      const next = prev.filter((id) => alive.has(id));
      for (const id of autoIds) {
        if (!next.includes(id)) next.push(id);
      }
      const same = next.length === prev.length && next.every((id, i) => id === prev[i]);
      return same ? prev : next;
    });
  }, [items]);

  // 勾选项跟随最新快照：任务消失（已被删）或变成进行中（被重启 / 被认领）就移出选择，
  // 避免删除请求带上不该删的行（服务端仍会再挡一次）
  useEffect(() => {
    setSelectedIds((prev) => {
      const next = prev.filter((id) => items.some((i) => i.id === id && !ACTIVE.has(i.status)));
      return next.length === prev.length ? prev : next;
    });
  }, [items]);

  // ---- 停止 / 重启 / 删除（spec.md §5.1）：写入后由 SSE 自动推送新状态，无需手动刷新 ----
  const { message, modal } = App.useApp();

  const callAction = useCallback(async (id: string, action: "stop" | "restart") => {
    const res = await fetch(`/api/admin/jobs/${id}/${action}`, { method: "POST" });
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      throw new Error(body?.error?.message ?? `请求失败（HTTP ${res.status}）`);
    }
  }, []);

  const handleStop = (row: JobItem) => {
    modal.confirm({
      title: `确认取消任务 ${row.id.slice(0, 12)}…？`,
      content: (
        <Typography.Text type="danger">
          排队中的任务立即撤下队列；执行中的任务会通知 worker 立即中断（杀掉 ffmpeg 进程、中止拉取）。
          取消后任务显示「已取消」，可用「重启」重新入队。
        </Typography.Text>
      ),
      okText: "取消任务",
      okButtonProps: { danger: true },
      cancelText: "返回",
      onOk: async () => {
        try {
          await callAction(row.id, "stop");
          message.success("取消请求已提交");
        } catch (e) {
          message.error(e instanceof Error ? e.message : "取消失败");
        }
      },
    });
  };

  const handleRestart = (row: JobItem) => {
    modal.confirm({
      title: `确认重启任务 ${row.id.slice(0, 12)}…？`,
      content: <Typography.Text>将清零尝试次数并重新入队（排队中），按当前模板配置重跑。</Typography.Text>,
      okText: "重启",
      cancelText: "取消",
      onOk: async () => {
        try {
          await callAction(row.id, "restart");
          message.success("任务已重新入队");
        } catch (e) {
          message.error(e instanceof Error ? e.message : "重启失败");
        }
      },
    });
  };

  // 删除（2026-11-14）：仅终结态；批量与单条同一个入口
  const handleDelete = useCallback(
    (ids: string[]) => {
      if (!ids.length) return;
      const first = ids[0]!;
      modal.confirm({
        title: ids.length > 1 ? `确认删除 ${ids.length} 个任务？` : `确认删除任务 ${first.slice(0, 12)}…？`,
        content: (
          <Typography.Text type="secondary">
            只删除任务记录，已产出的播放文件不受影响；进行中的任务不能删除，删除后不可恢复。
          </Typography.Text>
        ),
        okText: "删除",
        okButtonProps: { danger: true },
        cancelText: "取消",
        onOk: async () => {
          try {
            const res = await fetch("/api/admin/jobs", {
              method: "DELETE",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ids }),
            });
            const body = (await res.json().catch(() => null)) as
              | { deleted?: number; skipped?: Array<{ id: string; reason: string }>; error?: { message?: string } }
              | null;
            if (!res.ok) throw new Error(body?.error?.message ?? `请求失败（HTTP ${res.status}）`);
            const deleted = body?.deleted ?? 0;
            const skipped = body?.skipped?.length ?? 0;
            message.success(`已删除 ${deleted} 个任务${skipped ? `，${skipped} 个进行中未删除` : ""}`);
            setSelectedIds((prev) => prev.filter((id) => !ids.includes(id)));
          } catch (e) {
            message.error(e instanceof Error ? e.message : "删除失败");
          }
        },
      });
    },
    [message, modal],
  );

  const rowNow = (row: JobItem): number => (ACTIVE.has(row.status) ? now : 0);

  // 模板筛选选项：按当前快照里的模板名去重排序，空模板用「—」
  const templateFilters = Array.from(
    new Set(items.map((item) => item.template_name).filter((name): name is string => name != null)),
  )
    .sort((a, b) => a.localeCompare(b))
    .map((name) => ({ text: name, value: name }));
  if (items.some((item) => item.template_name == null)) {
    templateFilters.push({ text: "—", value: "__none__" });
  }

  const columns: ColumnsType<JobItem> = [
    {
      title: "任务",
      dataIndex: "id",
      width: 115,
      render: (id: string) => (
        <Tooltip title={id}>
          <span style={{ fontSize: 12 }}>{id.slice(0, 12)}…</span>
        </Tooltip>
      ),
    },
    {
      title: "媒资",
      key: "media",
      width: 175,
      render: (_, row) => (
        <Space size={6} style={{ minWidth: 0 }}>
          <Typography.Text code style={{ fontSize: 12 }}>
            {row.media_id}
          </Typography.Text>
          <Typography.Text type="secondary" ellipsis style={{ fontSize: 12, maxWidth: 80 }}>
            {row.media_title ?? "—"}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "模板",
      dataIndex: "template_name",
      width: 110,
      ellipsis: true,
      filters: templateFilters,
      filterSearch: true,
      onFilter: (value, row) =>
        value === "__none__" ? row.template_name == null : row.template_name === value,
      render: (name: string | null) => name ?? "—",
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 115,
      filters: Object.entries(STATUS_META).map(([value, meta]) => ({ text: meta.label, value })),
      onFilter: (value, row) => row.status === value,
      render: (status: string, row) => {
        const meta = STATUS_META[status] ?? { color: "default", label: status };
        const st = jobActionState({
          status: row.status,
          leaseActive: row.lease_active,
          cancelRequested: row.cancel_requested_at != null,
        });
        const tag =
          status === "FAILED" && row.last_error ? (
            <Tooltip title={row.last_error}>
              <Tag color={meta.color}>{meta.label}</Tag>
            </Tooltip>
          ) : (
            <Tag color={meta.color}>{meta.label}</Tag>
          );
        return (
          <Space size={4}>
            {tag}
            {st.cancelling && (
              <Tooltip title="取消请求已提交，正在中断执行（worker 每 2 秒轮询一次，通常数秒内完成）">
                <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                  取消中
                </Tag>
              </Tooltip>
            )}
            {st.leaseExpired && (
              <Tooltip title="worker 失联：租约已过期，任务不会再被继续执行；可取消，或重启 worker 后等待重派">
                <Tag color="warning" style={{ marginInlineEnd: 0 }}>
                  中断
                </Tag>
              </Tooltip>
            )}
          </Space>
        );
      },
    },
    {
      title: "耗时",
      key: "duration",
      width: 85,
      render: (_, row) => duration(row, now),
    },
    {
      title: "创建时间",
      dataIndex: "created_at",
      width: 145,
      render: (v: string) => (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {formatTime(v)}
        </Typography.Text>
      ),
    },
    {
      title: "操作",
      key: "ops",
      width: 150,
      render: (_, row) => {
        const st = jobActionState({
          status: row.status,
          leaseActive: row.lease_active,
          cancelRequested: row.cancel_requested_at != null,
        });
        return (
          <Space size={0}>
            {st.canStop && (
              <Button danger type="link" size="small" onClick={() => handleStop(row)}>
                取消
              </Button>
            )}
            {st.canRestart && (
              <Button type="link" size="small" onClick={() => handleRestart(row)}>
                重启
              </Button>
            )}
            {!ACTIVE.has(row.status) && (
              <Button danger type="link" size="small" onClick={() => handleDelete([row.id])}>
                删除
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <ProCard bordered={false}>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button icon={<ReloadOutlined />} onClick={() => setReconnect((n) => n + 1)} loading={loading}>
          刷新
        </Button>
        <Button
          danger
          icon={<DeleteOutlined />}
          disabled={!selectedIds.length}
          onClick={() => handleDelete(selectedIds)}
        >
          删除选中{selectedIds.length ? `（${selectedIds.length}）` : ""}
        </Button>
        <Tag color={CONN_META[conn].color}>{CONN_META[conn].label}</Tag>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          <ThunderboltOutlined /> 同一媒资同时只允许一个进行中的转码任务
        </Typography.Text>
      </Space>

      <div ref={tableRef}>
        <Table<JobItem>
          rowKey="id"
          columns={columns}
          dataSource={items}
          loading={loading}
          expandable={{
            expandedRowKeys: expandedKeys,
            onExpandedRowsChange: (keys) => setExpandedKeys(keys.map(String)),
            expandedRowRender: (row) => <JobDetail job={row} now={rowNow(row)} />,
          }}
          rowSelection={{
            selectedRowKeys: selectedIds,
            onChange: (keys) => setSelectedIds(keys.map(String)),
            // 进行中的任务不可勾选（取消后才能删）
            getCheckboxProps: (row) => ({ disabled: ACTIVE.has(row.status) }),
          }}
          pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 个任务` }}
          size="middle"
          scroll={{ y: bodyHeight }}
          locale={{
            emptyText: <Empty description="暂无转码任务（在「媒资管理 → 更多 → 转码」发起）" />,
          }}
        />
      </div>
    </ProCard>
  );
}
