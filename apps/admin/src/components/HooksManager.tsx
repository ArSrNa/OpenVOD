"use client";

// 事件管理页（/hooks，ADR-0027）：按转码 / 媒资分组的事件列表、新建 / 编辑、测试、
// 交付记录与手动重试。执行逻辑在服务端 @openvod/hooks/runner；这里只负责交互。
import {
  DeleteOutlined,
  EditOutlined,
  HistoryOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  QuestionCircleOutlined,
  ReloadOutlined,
} from "@ant-design/icons";
import { ProCard } from "@ant-design/pro-components";
import type { HookDeliveryDetail, HookDeliverySummary, HookDTOValue } from "@openvod/contracts";
import {
  HOOK_EVENT_META,
  HOOK_VARIABLE_DEFS,
  hookEventsForModule,
  isHookEventName,
  type HookEventName,
  type HookVariableKey,
} from "@openvod/hooks/events";
import type { HookModule, HookRunAs, HookRuntime } from "@openvod/shared";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Drawer,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildHookPrompt } from "@/lib/hook-prompt";
import { useTableBodyHeight } from "./tableScroll";

const MonacoScriptEditor = dynamic(() => import("./MonacoScriptEditor"), {
  ssr: false,
  loading: () => <Input.TextArea rows={14} disabled placeholder="编辑器加载中…" />,
});

interface HookItem extends HookDTOValue {
  latest_delivery: HookDeliverySummary | null;
}

interface HookFormValues {
  name: string;
  events: HookEventName[];
  script: string;
  run_as: HookRunAs;
  runtime: HookRuntime;
  timeout_s: number;
  sort_order: number;
  enabled: boolean;
}

interface VariableRow {
  key: HookVariableKey;
  env: string;
  label: string;
  description: string;
  example: string;
  scope: string;
}

const STATUS_META: Record<string, { label: string; color: string }> = {
  PENDING: { label: "等待中", color: "default" },
  RUNNING: { label: "执行中", color: "processing" },
  SUCCESS: { label: "成功", color: "success" },
  FAILED: { label: "失败", color: "error" },
  TIMEOUT: { label: "超时", color: "warning" },
};

const TAB_ITEMS = [
  { key: "transcode", label: "转码事件" },
  { key: "media", label: "媒资事件" },
  { key: "user", label: "用户事件" },
];

const MODULE_LABELS: Record<HookModule, string> = {
  transcode: "转码事件",
  media: "媒资事件",
  user: "用户事件",
};

const VARIABLE_COLUMNS: ColumnsType<VariableRow> = [
  {
    title: "变量",
    dataIndex: "env",
    width: 220,
    render: (env: string) => <Typography.Text code>{env}</Typography.Text>,
  },
  { title: "含义", dataIndex: "label", width: 140 },
  { title: "说明", dataIndex: "description" },
  { title: "示例", dataIndex: "example", width: 220, ellipsis: true },
  { title: "范围", dataIndex: "scope", width: 160 },
];

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}

function deliveryStatusTag(delivery: HookDeliverySummary | HookDeliveryDetail | null) {
  if (!delivery) return <Typography.Text type="secondary">—</Typography.Text>;
  if (delivery.error === "stale") {
    return <Tag color="error">已失联</Tag>;
  }
  const meta = STATUS_META[delivery.status] ?? { label: delivery.status, color: "default" };
  return <Tag color={meta.color}>{meta.label}</Tag>;
}

function hookModuleOf(hook: HookItem): HookModule {
  const first = hook.events.find(isHookEventName);
  return first ? HOOK_EVENT_META[first].module : "transcode";
}

async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body.error?.message ?? `请求失败（HTTP ${res.status}）`;
  } catch {
    return `请求失败（HTTP ${res.status}）`;
  }
}

export function HooksManager() {
  const { message } = App.useApp();
  const [form] = Form.useForm<HookFormValues>();
  const tableRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useTableBodyHeight(tableRef);

  const [items, setItems] = useState<HookItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<HookModule>("transcode");
  const [canRunAsRoot, setCanRunAsRoot] = useState(false);

  const [modalOpen, setModalOpen] = useState(false);
  const [modalModule, setModalModule] = useState<HookModule>("transcode");
  const [editing, setEditing] = useState<HookItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const [promptOpen, setPromptOpen] = useState(false);
  const [promptText, setPromptText] = useState("");

  const [testOpen, setTestOpen] = useState(false);
  const [testHook, setTestHook] = useState<HookItem | null>(null);
  const [testEvent, setTestEvent] = useState<HookEventName | null>(null);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<HookDeliveryDetail | null>(null);

  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const [deliveryHookId, setDeliveryHookId] = useState<string | null>(null);
  const [deliveries, setDeliveries] = useState<HookDeliverySummary[]>([]);
  const [deliveriesLoading, setDeliveriesLoading] = useState(false);
  const [deliveryStatus, setDeliveryStatus] = useState<string | null>(null);
  const [deliveryTestOnly, setDeliveryTestOnly] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const [deliveryDetail, setDeliveryDetail] = useState<HookDeliveryDetail | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const deliveryTableRef = useRef<HTMLDivElement>(null);
  const deliveryTableHeight = useTableBodyHeight(deliveryTableRef);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/hooks", { cache: "no-store" });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { items: HookItem[]; can_run_as_root: boolean };
      setItems(data.items ?? []);
      setCanRunAsRoot(Boolean(data.can_run_as_root));
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    void load();
  }, [load]);

  const visibleItems = useMemo(
    () => items.filter((item) => hookModuleOf(item) === activeTab),
    [items, activeTab],
  );

  const selectedEvents = (Form.useWatch("events", form) ?? []) as HookEventName[];
  const runAsValue = Form.useWatch("run_as", form) as HookRunAs | undefined;
  const runtimeValue = (Form.useWatch("runtime", form) as HookRuntime | undefined) ?? "BASH";
  const eventOptions = useMemo(() => {
    const base = hookEventsForModule(modalModule);
    const extra = (selectedEvents as string[]).filter(
      (event) =>
        isHookEventName(event) &&
        HOOK_EVENT_META[event].module === modalModule &&
        !base.includes(event),
    );
    return [...base, ...extra].map((event) => ({
      value: event,
      label:
        `${HOOK_EVENT_META[event as HookEventName].label}（${event}）` +
        (HOOK_EVENT_META[event as HookEventName]?.inFirstVersion ? "" : " · 未在首版菜单"),
    }));
  }, [modalModule, selectedEvents]);

  const variableRows = useMemo<VariableRow[]>(() => {
    const keys: HookVariableKey[] = [];
    for (const event of selectedEvents) {
      const meta = HOOK_EVENT_META[event as HookEventName];
      if (!meta) continue;
      for (const key of meta.variables) {
        if (!keys.includes(key)) keys.push(key);
      }
    }
    return keys.map((key) => {
      const owners = selectedEvents
        .filter((event) => HOOK_EVENT_META[event]?.variables.includes(key))
        .map((event) => HOOK_EVENT_META[event].label);
      return {
        key,
        env: HOOK_VARIABLE_DEFS[key].env,
        label: HOOK_VARIABLE_DEFS[key].label,
        description: HOOK_VARIABLE_DEFS[key].description,
        example: HOOK_VARIABLE_DEFS[key].example,
        scope: owners.length === selectedEvents.length ? "全部" : `仅 ${owners.join("、")}`,
      };
    });
  }, [selectedEvents]);

  const openCreate = (module: HookModule) => {
    setEditing(null);
    setModalModule(module);
    form.resetFields();
    form.setFieldsValue({
      name: "",
      events: [],
      script: "",
      run_as: "CURRENT",
      runtime: "BASH",
      timeout_s: 10,
      sort_order: 0,
      enabled: true,
    });
    setModalOpen(true);
  };

  const openEdit = (hook: HookItem) => {
    setEditing(hook);
    setModalModule(hookModuleOf(hook));
    form.resetFields();
    form.setFieldsValue({
      name: hook.name,
      events: hook.events,
      script: hook.script,
      run_as: hook.run_as,
      runtime: hook.runtime,
      timeout_s: Math.max(1, Math.round(hook.timeout_ms / 1000)),
      sort_order: hook.sort_order,
      enabled: hook.enabled,
    });
    setModalOpen(true);
  };

  const submit = async () => {
    let values: HookFormValues;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    setSaving(true);
    try {
      const body = {
        name: values.name,
        events: values.events,
        script: values.script,
        run_as: values.run_as,
        runtime: values.runtime,
        timeout_ms: Math.round(values.timeout_s * 1000),
        sort_order: values.sort_order,
        enabled: values.enabled,
      };
      const res = await fetch(editing ? `/api/admin/hooks/${editing.id}` : "/api/admin/hooks", {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(await parseError(res));
      message.success(editing ? "事件已更新" : "事件已创建");
      setModalOpen(false);
      await load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleEnabled = async (hook: HookItem, enabled: boolean) => {
    setTogglingId(hook.id);
    try {
      const res = await fetch(`/api/admin/hooks/${hook.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      });
      if (!res.ok) throw new Error(await parseError(res));
      setItems((prev) => prev.map((item) => (item.id === hook.id ? { ...item, enabled } : item)));
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setTogglingId(null);
    }
  };

  const remove = async (hook: HookItem) => {
    try {
      const res = await fetch(`/api/admin/hooks/${hook.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error(await parseError(res));
      message.success("事件已删除；交付记录保留");
      await load();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const openPrompt = () => {
    const events = (form.getFieldValue("events") ?? []) as string[];
    if (!events.length) {
      message.warning("先选择触发类型");
      return;
    }
    setPromptText(
      buildHookPrompt({
        events,
        runtime: (form.getFieldValue("runtime") as HookRuntime | undefined) ?? "BASH",
      }),
    );
    setPromptOpen(true);
  };

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(promptText);
      message.success("提示词已复制");
    } catch {
      message.error("复制失败，请手动选中复制");
    }
  };

  const openTest = (hook: HookItem) => {
    setTestHook(hook);
    setTestEvent(hook.events[0] ?? null);
    setTestResult(null);
    setTestOpen(true);
  };

  const runTest = async () => {
    if (!testHook || !testEvent) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/admin/hooks/${testHook.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event: testEvent }),
      });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { item: HookDeliveryDetail };
      setTestResult(data.item);
      await load();
      if (deliveriesOpen) void loadDeliveries(deliveryHookId, deliveryStatus, deliveryTestOnly);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  const loadDeliveries = useCallback(
    async (hookId: string | null, status: string | null, testOnly: boolean) => {
      setDeliveriesLoading(true);
      try {
        const params = new URLSearchParams();
        if (hookId) params.set("hook_id", hookId);
        if (status) params.set("status", status);
        if (testOnly) params.set("is_test", "1");
        const res = await fetch(`/api/admin/hook-deliveries?${params.toString()}`, {
          cache: "no-store",
        });
        if (!res.ok) throw new Error(await parseError(res));
        const data = (await res.json()) as { items: HookDeliverySummary[] };
        setDeliveries(data.items ?? []);
      } catch (e) {
        message.error((e as Error).message);
      } finally {
        setDeliveriesLoading(false);
      }
    },
    [message],
  );

  const openDeliveries = (hookId: string | null) => {
    setDeliveryHookId(hookId);
    setDeliveryStatus(null);
    setDeliveryTestOnly(false);
    setDeliveriesOpen(true);
    void loadDeliveries(hookId, null, false);
  };

  const openDeliveryDetail = async (id: string) => {
    try {
      const res = await fetch(`/api/admin/hook-deliveries/${id}`, { cache: "no-store" });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { item: HookDeliveryDetail };
      setDeliveryDetail(data.item);
      setDetailOpen(true);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const retryDelivery = async (id: string) => {
    setRetryingId(id);
    try {
      const res = await fetch(`/api/admin/hook-deliveries/${id}/retry`, { method: "POST" });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { item: HookDeliveryDetail };
      message.success("已追加一次重试");
      setDeliveryDetail(data.item);
      setDetailOpen(true);
      await loadDeliveries(deliveryHookId, deliveryStatus, deliveryTestOnly);
      await load();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setRetryingId(null);
    }
  };

  const cleanupDeliveries = async () => {
    try {
      const res = await fetch("/api/admin/hook-deliveries", { method: "DELETE" });
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { deleted: number };
      message.success(`已清理 ${data.deleted} 条超过 30 天的记录`);
      await loadDeliveries(deliveryHookId, deliveryStatus, deliveryTestOnly);
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const columns: ColumnsType<HookItem> = [
    {
      title: "名称",
      dataIndex: "name",
      width: 180,
      render: (name: string, row) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{name}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            创建于 {formatTime(row.created_at)}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "触发类型",
      dataIndex: "events",
      width: 320,
      render: (events: HookEventName[]) => (
        <Space size={[4, 4]} wrap>
          {events.map((event) => (
            <Tag key={event} color="blue">
              {HOOK_EVENT_META[event]?.label ?? event}
            </Tag>
          ))}
        </Space>
      ),
    },
    {
      title: "脚本",
      dataIndex: "runtime",
      width: 90,
      render: (runtime: HookRuntime) => (
        <Tag color={runtime === "BUN" ? "geekblue" : "default"}>
          {runtime === "BUN" ? "Bun" : "Bash"}
        </Tag>
      ),
    },
    {
      title: "执行身份",
      dataIndex: "run_as",
      width: 120,
      render: (runAs: HookRunAs) =>
        runAs === "ROOT" ? <Tag color="volcano">root</Tag> : <Tag>当前用户</Tag>,
    },
    {
      title: "状态",
      dataIndex: "enabled",
      width: 90,
      render: (enabled: boolean, row) => (
        <Switch
          checked={enabled}
          loading={togglingId === row.id}
          onChange={(next) => void toggleEnabled(row, next)}
        />
      ),
    },
    {
      title: "最近一次交付",
      dataIndex: "latest_delivery",
      width: 190,
      render: (delivery: HookDeliverySummary | null) =>
        delivery ? (
          <Space size={6} wrap>
            {deliveryStatusTag(delivery)}
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatTime(delivery.created_at)}
            </Typography.Text>
          </Space>
        ) : (
          <Typography.Text type="secondary">尚未执行</Typography.Text>
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 280,
      render: (_, row) => (
        <Space size={0} wrap>
          <Button type="link" size="small" icon={<PlayCircleOutlined />} onClick={() => openTest(row)}>
            测试
          </Button>
          <Button type="link" size="small" icon={<HistoryOutlined />} onClick={() => openDeliveries(row.id)}>
            记录
          </Button>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
            编辑
          </Button>
          <Popconfirm
            title="删除事件"
            description="交付历史会保留；脚本不会被执行"
            onConfirm={() => void remove(row)}
          >
            <Button type="link" size="small" danger icon={<DeleteOutlined />}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const deliveryColumns: ColumnsType<HookDeliverySummary> = [
    {
      title: "时间",
      dataIndex: "created_at",
      width: 170,
      render: (value: string) => (
        <Typography.Text style={{ fontSize: 12, whiteSpace: "nowrap" }}>
          {formatTime(value)}
        </Typography.Text>
      ),
    },
    {
      title: "事件",
      dataIndex: "hook_name",
      width: 200,
      render: (name: string, row) => (
        <Space direction="vertical" size={0}>
          <Typography.Text>{name}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {row.event}
            {row.hook_id == null ? "（已删除）" : ""}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 100,
      render: (_: string, row) => (
        <Space size={4}>
          {deliveryStatusTag(row)}
          {row.is_test ? <Tag color="purple">测试</Tag> : null}
        </Space>
      ),
    },
    {
      title: "耗时",
      dataIndex: "duration_ms",
      width: 90,
      render: (value: number | null) => (value == null ? "—" : `${value} ms`),
    },
    {
      title: "退出码",
      dataIndex: "exit_code",
      width: 80,
      render: (value: number | null) => (value == null ? "—" : value),
    },
    {
      title: "错误",
      dataIndex: "error",
      ellipsis: true,
      render: (value: string | null) =>
        value === "stale" ? (
          <Typography.Text type="danger">执行进程失联</Typography.Text>
        ) : value ? (
          <Typography.Text type="danger" ellipsis={{ tooltip: value }}>
            {value}
          </Typography.Text>
        ) : (
          "—"
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 150,
      render: (_, row) => (
        <Space size={0}>
          <Button type="link" size="small" onClick={() => void openDeliveryDetail(row.id)}>
            详情
          </Button>
          <Button
            type="link"
            size="small"
            disabled={row.hook_id == null}
            loading={retryingId === row.id}
            onClick={() => void retryDelivery(row.id)}
          >
            重试
          </Button>
        </Space>
      ),
    },
  ];

  return (
    <ProCard bordered={false}>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 12 }}>
        脚本在事件发生时执行，可调用任意命令（如 Python、curl）。只用 bash、coreutils、curl、jq；
        有数据访问权限的人能看到脚本内容，不要把长期密钥写进脚本。运行环境必须能执行 shell。
      </Typography.Paragraph>
      <Tabs
        activeKey={activeTab}
        onChange={(key) => setActiveTab(key as HookModule)}
        items={TAB_ITEMS}
        tabBarExtraContent={
          <Space wrap>
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => openCreate(activeTab)}
            >
              新建事件
            </Button>
            <Button icon={<HistoryOutlined />} onClick={() => openDeliveries(null)}>
              交付记录
            </Button>
            <Button icon={<ReloadOutlined />} onClick={() => void load()} loading={loading}>
              刷新
            </Button>
          </Space>
        }
      />
      <div ref={tableRef}>
        <Table<HookItem>
          rowKey="id"
          columns={columns}
          dataSource={visibleItems}
          loading={loading}
          pagination={{ pageSize: 20, showTotal: (total) => `共 ${total} 个事件` }}
          size="middle"
          scroll={{ x: 1270, y: bodyHeight }}
          locale={{
            emptyText: (
              <Empty
                description={`暂无该模块事件，点击「新建事件」创建`}
              />
            ),
          }}
        />
      </div>

      <Modal
        title={editing ? `编辑事件：${editing.name}` : "新建事件"}
        open={modalOpen}
        width={1080}
        confirmLoading={saving}
        onOk={() => void submit()}
        onCancel={() => setModalOpen(false)}
        destroyOnHidden
        okText={editing ? "保存" : "创建"}
      >
        <Form<HookFormValues> form={form} layout="vertical" style={{ marginTop: 8 }}>
          <Space size="middle" style={{ display: "flex" }} align="start">
            <Form.Item
              name="name"
              label="名称"
              rules={[{ required: true, message: "请输入名称" }]}
              style={{ flex: 1 }}
            >
              <Input placeholder="例如：上传完成推送到业务系统" maxLength={100} />
            </Form.Item>
            <Form.Item name="run_as" label="执行身份" style={{ width: 180 }}>
              <Select
                options={[
                  { value: "CURRENT", label: "容器当前用户" },
                  {
                    value: "ROOT",
                    label: "root",
                    // 媒资 / 用户事件在 admin 执行：admin 不是 root 时不可选；转码事件由执行进程运行时再校验
                    disabled: modalModule !== "transcode" && !canRunAsRoot,
                  },
                ]}
              />
            </Form.Item>
            <Form.Item name="runtime" label="脚本类型" style={{ width: 170 }}>
              <Select
                options={[
                  { value: "BASH", label: "Bash" },
                  { value: "BUN", label: "Node.js（Bun）" },
                ]}
              />
            </Form.Item>
            <Form.Item name="timeout_s" label="超时" style={{ width: 120 }}>
              <InputNumber min={1} max={60} suffix="秒" style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="sort_order" label="排序" style={{ width: 100 }}>
              <InputNumber min={0} max={9999} style={{ width: "100%" }} />
            </Form.Item>
            <Form.Item name="enabled" label="启用" valuePropName="checked">
              <Switch />
            </Form.Item>
          </Space>

          <Form.Item
            name="events"
            label={`触发类型（${MODULE_LABELS[modalModule]}）`}
            rules={[{ required: true, message: "至少选择一个触发类型" }]}
            extra="一个事件只能绑定同一模块的触发类型。"
          >
            <Checkbox.Group options={eventOptions} />
          </Form.Item>

          {runAsValue === "ROOT" ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message="root 脚本可以读写容器内所有文件和环境变量，只给可信脚本使用。"
            />
          ) : null}

          <Form.Item
            name="script"
            label={
              <Space>
                <span>触发脚本</span>
                <Tooltip title="使用可自定义事件完成后触发的脚本">
                  <QuestionCircleOutlined style={{ color: "inherit", opacity: 0.45, cursor: "help" }} />
                </Tooltip>
                <Button type="link" size="small" onClick={openPrompt}>
                  生成 AI 提示词
                </Button>
              </Space>
            }
            rules={[{ required: true, message: "请输入脚本" }]}
            extra="保存时不执行。Bash 可用 bash、coreutils、curl、jq；Node.js 用 Bun 运行时。"
          >
            <MonacoScriptEditor
              language={runtimeValue === "BUN" ? "javascript" : "shell"}
              height={380}
              placeholder={
                runtimeValue === "BUN"
                  ? "console.log('Hello World') // 将会在stdout内看到Hello World"
                  : undefined
              }
            />
          </Form.Item>

          <Typography.Text strong>可用变量</Typography.Text>
          <Table
            style={{ marginTop: 8 }}
            size="small"
            rowKey="key"
            pagination={false}
            dataSource={variableRows}
            locale={{ emptyText: "选择触发类型后展示" }}
            columns={VARIABLE_COLUMNS}
          />
        </Form>
      </Modal>

      <Modal
        title="AI 提示词"
        open={promptOpen}
        width={820}
        onCancel={() => setPromptOpen(false)}
        footer={[
          <Button key="copy" type="primary" onClick={() => void copyPrompt()}>
            复制
          </Button>,
          <Button key="close" onClick={() => setPromptOpen(false)}>
            关闭
          </Button>,
        ]}
      >
        <Typography.Paragraph type="secondary">
          只包含事件和变量说明，不含真实地址或密钥；按需补充自己的命令。
        </Typography.Paragraph>
        <Input.TextArea
          value={promptText}
          readOnly
          rows={20}
          style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}
        />
      </Modal>

      <Modal
        title={testHook ? `测试事件：${testHook.name}` : "测试事件"}
        open={testOpen}
        width={760}
        onCancel={() => setTestOpen(false)}
        footer={[
          <Button key="close" onClick={() => setTestOpen(false)}>
            关闭
          </Button>,
          <Button key="run" type="primary" loading={testing} onClick={() => void runTest()}>
            执行测试
          </Button>,
        ]}
      >
        <Space direction="vertical" size="middle" style={{ display: "flex" }}>
          <Alert
            type="warning"
            showIcon
            message="会真实执行脚本，可能产生外部请求或修改文件。测试环境与转码执行环境不同，结果不代表生产可执行。"
          />
          <Space>
            <span>触发类型：</span>
            <Select
              style={{ width: 320 }}
              value={testEvent}
              onChange={(value) => setTestEvent(value)}
              options={(testHook?.events ?? []).map((event) => ({
                value: event,
                label: `${HOOK_EVENT_META[event]?.label ?? event}（${event}）`,
              }))}
            />
          </Space>
          {testResult ? (
            <Space direction="vertical" size="small" style={{ display: "flex" }}>
              <Space wrap>
                {deliveryStatusTag(testResult)}
                <span>退出码：{testResult.exit_code ?? "—"}</span>
                <span>耗时：{testResult.duration_ms ?? "—"} ms</span>
              </Space>
              {testResult.error ? <Alert type="error" showIcon message={testResult.error} /> : null}
              <Typography.Text strong>stdout</Typography.Text>
              <Input.TextArea
                value={testResult.stdout ?? ""}
                readOnly
                rows={6}
                style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}
              />
              <Typography.Text strong>stderr</Typography.Text>
              <Input.TextArea
                value={testResult.stderr ?? ""}
                readOnly
                rows={6}
                style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}
              />
            </Space>
          ) : (
            <Typography.Text type="secondary">尚未执行。</Typography.Text>
          )}
        </Space>
      </Modal>

      <Drawer
        title={deliveryHookId ? "交付记录（当前事件）" : "交付记录"}
        open={deliveriesOpen}
        width={1080}
        onClose={() => setDeliveriesOpen(false)}
        afterOpenChange={(open) => {
          // 抽屉内容挂载晚于 useTableBodyHeight 的首次测量：打开后触发一次 resize 重算
          if (open) window.dispatchEvent(new Event("resize"));
        }}
        extra={
          <Space wrap>
            <Select
              allowClear
              placeholder="全部状态"
              style={{ width: 130 }}
              value={deliveryStatus}
              onChange={(value) => {
                setDeliveryStatus(value ?? null);
                void loadDeliveries(deliveryHookId, value ?? null, deliveryTestOnly);
              }}
              options={Object.entries(STATUS_META).map(([value, meta]) => ({
                value,
                label: meta.label,
              }))}
            />
            <Space size={4}>
              <span>仅测试</span>
              <Switch
                checked={deliveryTestOnly}
                onChange={(checked) => {
                  setDeliveryTestOnly(checked);
                  void loadDeliveries(deliveryHookId, deliveryStatus, checked);
                }}
              />
            </Space>
            <Button
              icon={<ReloadOutlined />}
              onClick={() => void loadDeliveries(deliveryHookId, deliveryStatus, deliveryTestOnly)}
              loading={deliveriesLoading}
            >
              刷新
            </Button>
            <Popconfirm
              title="清理 30 天前的交付记录"
              description="删除后无法恢复"
              onConfirm={() => void cleanupDeliveries()}
            >
              <Button danger icon={<DeleteOutlined />}>
                清理过期
              </Button>
            </Popconfirm>
          </Space>
        }
      >
        <div ref={deliveryTableRef}>
          <Table<HookDeliverySummary>
            rowKey="id"
            size="middle"
            columns={deliveryColumns}
            dataSource={deliveries}
            loading={deliveriesLoading}
            pagination={{ pageSize: 20, showTotal: (total) => `共 ${total} 条` }}
            scroll={{ x: 1000, y: deliveryTableHeight }}
            locale={{ emptyText: <Empty description="暂无交付记录" /> }}
          />
        </div>
      </Drawer>

      <Modal
        title="交付详情"
        open={detailOpen}
        width={900}
        onCancel={() => setDetailOpen(false)}
        footer={[
          <Button key="close" onClick={() => setDetailOpen(false)}>
            关闭
          </Button>,
        ]}
      >
        {deliveryDetail ? (
          <Space direction="vertical" size="small" style={{ display: "flex" }}>
            <Space wrap>
              {deliveryStatusTag(deliveryDetail)}
              <span>事件：{deliveryDetail.event}</span>
              <span>Hook：{deliveryDetail.hook_name}</span>
              {deliveryDetail.is_test ? <Tag color="purple">测试</Tag> : null}
            </Space>
            <Space wrap>
              <span>事件 ID：{deliveryDetail.event_id}</span>
              {deliveryDetail.dedupe_key ? <span>去重键：{deliveryDetail.dedupe_key}</span> : null}
              <span>尝试：{deliveryDetail.attempt}</span>
              <span>脚本：{deliveryDetail.runtime === "BUN" ? "Node.js（Bun）" : "Bash"}</span>
              <span>耗时：{deliveryDetail.duration_ms ?? "—"} ms</span>
              <span>退出码：{deliveryDetail.exit_code ?? "—"}</span>
            </Space>
            {deliveryDetail.error ? <Alert type="error" showIcon message={deliveryDetail.error} /> : null}
            <Typography.Text strong>payload</Typography.Text>
            <Input.TextArea
              value={JSON.stringify(deliveryDetail.payload, null, 2)}
              readOnly
              rows={12}
              style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" }}
            />
            <Typography.Text strong>stdout</Typography.Text>
            <Input.TextArea value={deliveryDetail.stdout ?? ""} readOnly rows={5} />
            <Typography.Text strong>stderr</Typography.Text>
            <Input.TextArea value={deliveryDetail.stderr ?? ""} readOnly rows={5} />
          </Space>
        ) : null}
      </Modal>
    </ProCard>
  );
}
