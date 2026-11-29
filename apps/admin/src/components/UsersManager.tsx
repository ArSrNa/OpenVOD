"use client";

// 播放端用户管理页（/users，ADR-0004 `users` 表；ADR-0007 账户域）：
//   列表 / 新建 / 编辑（基础信息｜分发策略两个 Tab，并发与上限归分发策略）/ 重置密码 / 吊销会话 / 删除。
// 与 admin_users（better-auth 控制台账号）是两套体系，本页只管播放端用户（App 登录账号）。
//
// 关键安全口径（ADR-0007，服务端强制，UI 只做提示）：
//   - 封禁（ACTIVE → DISABLED）立即吊销该用户全部未过期播放会话，分发端 login 直接拒绝；
//   - 重置密码同样吊销会话——否则旧凭据签发的 JWT 在 exp 前仍可播放；
//   - 已下发分片 token 在自身 exp 内仍有效（ADR-0006 已声明接受）；
//   - 口令只写不读：界面无任何查看口令 / 哈希的入口，DTO 也不返回 password_hash。
import {
  DeleteOutlined,
  EditOutlined,
  KeyOutlined,
  PlusOutlined,
  ReloadOutlined,
  SettingOutlined,
  StopOutlined,
  ThunderboltOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import { ProCard } from "@ant-design/pro-components";
import {
  App,
  Button,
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
  TreeSelect,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { generatePassword } from "@/lib/random-password";
import { useTableBodyHeight } from "./tableScroll";

// ---- 与 contracts UserDTO 对应的客户端形状 ----

type UserStatus = "ACTIVE" | "DISABLED";
type ListMode = "all" | "categories" | "media" | "none";
type ConcurrencyMode = "limit" | "unlimited";

/** 用户级分发策略（ADR-0022，与 contracts DistributionPolicy 同形） */
interface UserDistributionPolicy {
  list_scope?: { mode?: ListMode; category_ids?: string[]; media_ids?: string[] };
  allow_list?: boolean;
  template_ids?: string[] | null;
  subtitles?: boolean;
  lyrics?: boolean;
  media_types?: ("VIDEO" | "AUDIO")[];
  allow_original?: boolean;
}

interface UserItem {
  id: string;
  username: string;
  display_name: string | null;
  status: UserStatus;
  /** 单用户并发播放会话上限，0 = 不限（ADR-0007） */
  max_concurrent_sessions: number;
  /** 并发模式：unlimited 时忽略上限列（ADR-0022） */
  concurrency_mode: ConcurrencyMode;
  /** 分发策略；null = 全部最宽松 */
  distribution_policy: UserDistributionPolicy | null;
  /** 未过期且未吊销的播放会话数 */
  active_sessions: number;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

/** 基础信息 Tab 表单值（口令仅新建时出现） */
interface UserFormValues {
  username?: string;
  display_name?: string;
  password?: string;
  status: UserStatus;
}

/** 分发策略 Tab 表单值（并发与上限也归这一页） */
interface PolicyFormValues {
  concurrency_mode: ConcurrencyMode;
  max_concurrent_sessions: number;
  list_mode: ListMode;
  category_ids?: string[];
  media_ids?: string[];
  allow_list: boolean;
  template_ids?: string[];
  subtitles: boolean;
  lyrics: boolean;
  media_types: ("VIDEO" | "AUDIO")[];
  allow_original: boolean;
}

type UserModalTab = "basic" | "policy";

interface CategoryOption {
  id: string;
  kind: "VIDEO" | "AUDIO";
  name: string;
  parent_id: string | null;
  is_system: boolean;
}

interface TemplateOption {
  id: string;
  name: string;
  kind: "VIDEO" | "AUDIO";
}

interface MediaOption {
  id: string;
  title: string;
  status: string;
  has_poster: boolean;
}

interface DistributionOptions {
  categories: CategoryOption[];
  templates: TemplateOption[];
  media: MediaOption[];
}

interface TreeSelectNode {
  value: string;
  title: string;
  children: TreeSelectNode[];
}

/** 扁平分类 → TreeSelect 树（无限层级；孤儿节点按顶级处理） */
function buildCategoryTree(categories: CategoryOption[]): TreeSelectNode[] {
  const nodes = new Map<string, TreeSelectNode>();
  for (const c of categories) nodes.set(c.id, { value: c.id, title: c.name, children: [] });
  const roots: TreeSelectNode[] = [];
  for (const c of categories) {
    const node = nodes.get(c.id);
    if (!node) continue;
    const parent = c.parent_id ? nodes.get(c.parent_id) : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  return roots;
}

const MAX_CONCURRENT_SESSIONS_MAX = 10_000;

function formatTime(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString("zh-CN", { hour12: false });
}

/** 统一错误信封取消息 */
async function parseError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: { message?: string } };
    return body?.error?.message ?? `请求失败（HTTP ${res.status}）`;
  } catch {
    return `请求失败（HTTP ${res.status}）`;
  }
}

export function UsersManager() {
  const { message } = App.useApp();
  const router = useRouter();
  // 表格滚动约定（spec.md §3）：表体限高内部滚动、表头固定，页面不随条目数增长
  const tableRef = useRef<HTMLDivElement>(null);
  const bodyHeight = useTableBodyHeight(tableRef);
  const [form] = Form.useForm<UserFormValues>();
  const [policyForm] = Form.useForm<PolicyFormValues>();
  const [items, setItems] = useState<UserItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<UserItem | null>(null);
  const [userModalTab, setUserModalTab] = useState<UserModalTab>("basic");
  const [saving, setSaving] = useState(false);
  /** 重置密码弹窗的目标用户 */
  const [pwdTarget, setPwdTarget] = useState<UserItem | null>(null);
  const [pwdTargetOpen, setPwdTargetOpen] = useState(false);
  const [pwdSaving, setPwdSaving] = useState(false);
  const [pwdForm] = Form.useForm<{ password: string; confirm: string }>();
  /** 初始密码明文可见性：随机生成后自动展开，便于复制交付 */
  const [createPwdVisible, setCreatePwdVisible] = useState(false);
  /** 重置密码明文可见性（同上） */
  const [resetPwdVisible, setResetPwdVisible] = useState(false);
  /** 吊销会话进行中的用户 id */
  const [revokingId, setRevokingId] = useState<string | null>(null);
  /** 分发策略表单选项（分类树 + 转码模板 + 媒资，只读） */
  const [options, setOptions] = useState<DistributionOptions>({
    categories: [],
    templates: [],
    media: [],
  });
  /** 指定媒资选择弹窗：临时勾选，确认后写回策略表单 */
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  const [mediaPickerSelected, setMediaPickerSelected] = useState<string[]>([]);
  const listMode = Form.useWatch("list_mode", policyForm);
  const selectedMediaTypes = Form.useWatch("media_types", policyForm);
  const selectedMediaIds = Form.useWatch("media_ids", policyForm);
  const concurrencyMode = Form.useWatch("concurrency_mode", policyForm);

  /** 会话过期 / 未登录统一回登录页 */
  const handleUnauthorized = useCallback(() => {
    message.warning("登录已过期，请重新登录");
    router.push("/login");
  }, [message, router]);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/admin/users", { cache: "no-store" });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const data = (await res.json()) as { items: UserItem[] };
      setItems(data.items);
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [handleUnauthorized, message]);

  useEffect(() => {
    void reload();
  }, [reload]);

  /** 选项只读加载：失败不阻塞用户列表，仅在表单里退化为空选择 */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/admin/distribution-options", { cache: "no-store" });
        if (res.status === 401) return; // 列表请求统一处理登录过期
        if (!res.ok) throw new Error(await parseError(res));
        const data = (await res.json()) as DistributionOptions;
        if (!cancelled) setOptions(data);
      } catch (e) {
        if (!cancelled) message.error(`读取分发选项失败：${(e as Error).message}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [message]);

  const categoryTree = useMemo(() => {
    const types = selectedMediaTypes?.length ? selectedMediaTypes : (["VIDEO", "AUDIO"] as const);
    return buildCategoryTree(options.categories.filter((c) => types.includes(c.kind)));
  }, [options.categories, selectedMediaTypes]);
  const templateOptions = useMemo(() => {
    const types = selectedMediaTypes?.length ? selectedMediaTypes : (["VIDEO", "AUDIO"] as const);
    return options.templates
      .filter((t) => types.includes(t.kind))
      .map((t) => ({ value: t.id, label: t.name }));
  }, [options.templates, selectedMediaTypes]);

  /** 两个 Tab 共用一次保存：并发字段走用户列，其余走 distribution_policy JSON */
  const fillPolicyForm = (item: UserItem | null) => {
    const policy = item?.distribution_policy;
    policyForm.setFieldsValue({
      concurrency_mode: item?.concurrency_mode ?? "limit",
      max_concurrent_sessions: item?.max_concurrent_sessions ?? 0,
      list_mode: policy?.list_scope?.mode ?? "all",
      category_ids: policy?.list_scope?.category_ids ?? [],
      media_ids: policy?.list_scope?.media_ids ?? [],
      allow_list: policy?.allow_list !== false,
      template_ids: policy?.template_ids ?? [],
      subtitles: policy?.subtitles !== false,
      lyrics: policy?.lyrics !== false,
      media_types: policy?.media_types?.length ? policy.media_types : ["VIDEO", "AUDIO"],
      allow_original: policy?.allow_original === true,
    });
  };

  const openCreate = () => {
    setEditing(null);
    form.setFieldsValue({ username: "", display_name: "", password: "", status: "ACTIVE" });
    fillPolicyForm(null);
    setCreatePwdVisible(false);
    setUserModalTab("basic");
    setModalOpen(true);
  };

  /** tab=basic 来自「编辑」；tab=policy 来自列表的「分发策略」，两者是同一个弹窗 */
  const openEdit = (item: UserItem, tab: UserModalTab = "basic") => {
    setEditing(item);
    form.setFieldsValue({
      // 用户名 / 口令不在编辑弹窗内：改用户名等同换账号（历史会话 / 播放记录都归属旧身份），
      // 当前里程碑以「新建 + 删除」替代；口令走独立的「重置密码」动作。
      username: item.username,
      display_name: item.display_name ?? "",
      status: item.status,
    });
    fillPolicyForm(item);
    setCreatePwdVisible(false);
    setUserModalTab(tab);
    setModalOpen(true);
  };

  const openPolicy = (item: UserItem) => openEdit(item, "policy");

  /** 媒资选择器以策略表单当前值为初始勾选，确认后一次性写回 */
  const openMediaPicker = () => {
    setMediaPickerSelected(policyForm.getFieldValue("media_ids") ?? []);
    setMediaPickerOpen(true);
  };

  const confirmMediaPicker = () => {
    policyForm.setFieldValue("media_ids", mediaPickerSelected);
    setMediaPickerOpen(false);
  };

  const submit = async () => {
    try {
      let basic: UserFormValues;
      let values: PolicyFormValues;
      try {
        [basic, values] = await Promise.all([
          form.validateFields(),
          policyForm.validateFields(),
        ]);
      } catch (e) {
        // 校验失败跳到出错的那个 Tab，否则红字藏在看不见的面板里
        const fields = (e as { errorFields?: Array<{ name?: string[] }> }).errorFields?.map(
          (f) => f.name?.[0],
        ) ?? [];
        setUserModalTab(
          fields.some((f) => f === "username" || f === "password" || f === "display_name")
            ? "basic"
            : "policy",
        );
        throw e;
      }
      if (values.list_mode === "media" && !values.media_ids?.length) {
        setUserModalTab("policy");
        message.warning("请至少选择一个媒资");
        return;
      }
      setSaving(true);
      const isCreate = !editing;
      const policy: UserDistributionPolicy = {
        list_scope: {
          mode: values.list_mode,
          category_ids: values.list_mode === "categories" ? (values.category_ids ?? []) : [],
          media_ids: values.list_mode === "media" ? (values.media_ids ?? []) : [],
        },
        allow_list: values.allow_list,
        template_ids: values.template_ids?.length ? values.template_ids : null,
        subtitles: values.subtitles,
        lyrics: values.lyrics,
        media_types: values.media_types,
        allow_original: values.allow_original,
      };
      const payload: Record<string, unknown> = {
        display_name: basic.display_name?.trim() || null,
        status: basic.status,
        concurrency_mode: values.concurrency_mode ?? "limit",
        max_concurrent_sessions: values.max_concurrent_sessions ?? 0,
        distribution_policy: policy,
      };
      if (isCreate) {
        payload.username = basic.username?.trim();
        payload.password = basic.password;
      }
      const res = await fetch(editing ? `/api/admin/users/${editing.id}` : "/api/admin/users", {
        method: isCreate ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const body = (await res.json()) as { revoked_sessions?: number };
      if (isCreate) {
        message.success("用户已创建");
      } else if (body.revoked_sessions) {
        // 封禁的会话侧效果：用户已下线，正在播放的会话立即失效
        message.success(`已保存，并吊销 ${body.revoked_sessions} 个进行中的播放会话`);
      } else {
        message.success("用户已更新");
      }
      setModalOpen(false);
      await reload();
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return; // 表单校验错误，弹窗内提示
      message.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openResetPassword = (item: UserItem) => {
    setPwdTarget(item);
    pwdForm.resetFields();
    setResetPwdVisible(false);
    setPwdTargetOpen(true);
  };

  /** 随机生成 12 位初始口令：填入「新建」表单并展开明文（仅用于复制交付，不落日志） */
  const fillRandomInitialPassword = () => {
    const generated = generatePassword(12);
    form.setFieldValue("password", generated);
    setCreatePwdVisible(true);
    void form.validateFields(["password"]).catch(() => { }); // 重新校验，清掉此前的校验红字
  };

  /** 随机生成 12 位新口令：填入「重置密码」表单（含确认框）并展开明文 */
  const fillRandomNewPassword = () => {
    const generated = generatePassword(12);
    pwdForm.setFieldValue("password", generated);
    pwdForm.setFieldValue("confirm", generated);
    setResetPwdVisible(true);
    void pwdForm.validateFields(["password", "confirm"]).catch(() => { });
  };

  const submitResetPassword = async () => {
    if (!pwdTarget) return;
    try {
      const values = await pwdForm.validateFields();
      setPwdSaving(true);
      const res = await fetch(`/api/admin/users/${pwdTarget.id}/password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: values.password }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const body = (await res.json()) as { revoked_sessions?: number };
      message.success(
        `「${pwdTarget.username}」口令已重置` +
        (body.revoked_sessions ? `，${body.revoked_sessions} 个旧会话已吊销` : ""),
      );
      setPwdTargetOpen(false);
      setPwdTarget(null);
    } catch (e) {
      if ((e as { errorFields?: unknown }).errorFields) return; // 表单校验错误，弹窗内提示
      message.error((e as Error).message);
    } finally {
      setPwdSaving(false);
    }
  };

  const revokeSessions = async (item: UserItem) => {
    setRevokingId(item.id);
    try {
      const res = await fetch(`/api/admin/users/${item.id}/revoke-sessions`, { method: "POST" });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const body = (await res.json()) as { revoked_sessions?: number };
      message.success(
        body.revoked_sessions
          ? `已吊销 ${body.revoked_sessions} 个进行中的播放会话（用户可重新登录）`
          : "没有需要吊销的会话",
      );
      await reload();
    } catch (e) {
      message.error((e as Error).message);
    } finally {
      setRevokingId(null);
    }
  };

  /** 启停（PATCH status）：封禁的会话侧效果由服务端执行，响应带回吊销条数 */
  const toggleStatus = async (item: UserItem) => {
    const next = item.status === "ACTIVE" ? "DISABLED" : "ACTIVE";
    try {
      const res = await fetch(`/api/admin/users/${item.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: next }),
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const body = (await res.json()) as { revoked_sessions?: number };
      if (next === "DISABLED") {
        message.warning(
          body.revoked_sessions
            ? `已封禁「${item.username}」，${body.revoked_sessions} 个进行中的播放会话已吊销`
            : `已封禁「${item.username}」`,
        );
      } else {
        message.success(`已启用「${item.username}」`);
      }
      await reload();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  const remove = async (item: UserItem) => {
    try {
      const res = await fetch(`/api/admin/users/${item.id}`, { method: "DELETE" });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      if (!res.ok) throw new Error(await parseError(res));
      const body = (await res.json()) as { revoked_sessions?: number };
      message.success(
        `用户「${item.username}」已删除` +
        (body.revoked_sessions ? `（${body.revoked_sessions} 个会话随用户级联删除）` : ""),
      );
      await reload();
    } catch (e) {
      message.error((e as Error).message);
    }
  };

  // 客户端过滤：用户量随运营增长后应改为服务端 keyword + 分页（同 /media 的处理时机再收敛）
  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return items;
    return items.filter(
      (u) =>
        u.username.toLowerCase().includes(kw) ||
        (u.display_name ?? "").toLowerCase().includes(kw),
    );
  }, [items, keyword]);

  const columns: ColumnsType<UserItem> = [
    {
      title: "用户名",
      dataIndex: "username",
      width: 180,
      render: (username: string, row) => (
        <Space size={6}>
          <Typography.Text strong>{username}</Typography.Text>
          {row.status === "DISABLED" && <Tag color="red">已封禁</Tag>}
        </Space>
      ),
    },
    {
      title: "展示名",
      dataIndex: "display_name",
      width: 160,
      ellipsis: true,
      render: (v: string | null) => v || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: "状态",
      dataIndex: "status",
      width: 90,
      render: (v: UserStatus) =>
        v === "ACTIVE" ? <Tag color="green">可用</Tag> : <Tag color="red">封禁</Tag>,
    },
    {
      title: "分发策略",
      key: "distribution_policy",
      width: 260,
      render: (_, row) => {
        const policy = row.distribution_policy;
        const mode = policy?.list_scope?.mode ?? "all";
        const scopeLabel =
          mode === "none"
            ? "不可播任何媒资"
            : mode === "categories"
              ? `${policy?.list_scope?.category_ids?.length ?? 0} 个分类`
              : mode === "media"
                ? `${policy?.list_scope?.media_ids?.length ?? 0} 个媒资`
                : "全部媒资";
        const tags = [scopeLabel];
        if (policy?.allow_list === false) tags.push("不提供列表");
        if (policy?.template_ids?.length) tags.push(`${policy.template_ids.length} 个模板`);
        else tags.push("全部模板");
        if (policy?.subtitles === false) tags.push("无字幕");
        if (policy?.lyrics === false) tags.push("无歌词");
        if (policy?.allow_original === true) tags.push("可访问原文件");
        const types = policy?.media_types;
        if (types?.length === 1) tags.push(types[0] === "AUDIO" ? "仅音频" : "仅视频");
        return (
          <Space size={4} wrap>
            {tags.map((t) => (
              <Tag
                key={t}
                color={
                  mode === "none" || policy?.allow_list === false || policy?.subtitles === false
                    ? "orange"
                    : undefined
                }
              >
                {t}
              </Tag>
            ))}
          </Space>
        );
      },
    },
    {
      title: "并发上限",
      dataIndex: "max_concurrent_sessions",
      width: 110,
      render: (v: number, row) =>
        row.concurrency_mode === "unlimited" || v === 0 ? (
          <Tooltip title="不限：不检查单用户并发播放会话数（ADR-0007 / ADR-0022）">
            <Typography.Text type="secondary">不限</Typography.Text>
          </Tooltip>
        ) : (
          v
        ),
    },
    {
      title: "进行中会话",
      dataIndex: "active_sessions",
      width: 110,
      render: (v: number) =>
        v > 0 ? (
          <Tag color="blue">{v}</Tag>
        ) : (
          <Typography.Text type="secondary">0</Typography.Text>
        ),
    },
    {
      title: "最近登录",
      dataIndex: "last_login_at",
      width: 160,
      render: (v: string | null) => (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {formatTime(v)}
        </Typography.Text>
      ),
    },
    {
      title: "注册时间",
      dataIndex: "created_at",
      width: 160,
      render: (v: string) => (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {formatTime(v)}
        </Typography.Text>
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 330,
      fixed: "right",
      render: (_, row) => (
        <Space size={4} wrap>
          <Button type="link" size="small" icon={<EditOutlined />} onClick={() => openEdit(row)}>
            编辑
          </Button>
          <Button
            type="link"
            size="small"
            icon={<SettingOutlined />}
            onClick={() => openPolicy(row)}
          >
            分发策略
          </Button>
          <Button
            type="link"
            size="small"
            icon={<KeyOutlined />}
            onClick={() => openResetPassword(row)}
          >
            重置密码
          </Button>
          <Button
            type="link"
            size="small"
            loading={revokingId === row.id}
            disabled={row.active_sessions === 0}
            onClick={() => void revokeSessions(row)}
          >
            吊销会话
          </Button>
          <Button
            type="link"
            size="small"
            danger={row.status === "ACTIVE"}
            icon={<StopOutlined />}
            onClick={() => void toggleStatus(row)}
          >
            {row.status === "ACTIVE" ? "封禁" : "启用"}
          </Button>
          <Popconfirm
            title="删除用户"
            description={
              <>
                删除后该用户的播放会话与播放记录一并级联删除，无法恢复。
                <br />
                如只想阻止登录，请改用「封禁」。
              </>
            }
            okText="删除"
            okButtonProps={{ danger: true }}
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

  const mediaColumns: ColumnsType<MediaOption> = [
    {
      title: "封面",
      dataIndex: "id",
      width: 88,
      render: (id: string, row) =>
        row.has_poster ? (
          <img
            src={`/api/admin/media/${encodeURIComponent(id)}/cover`}
            alt=""
            style={{ width: 64, height: 36, objectFit: "cover", borderRadius: 4 }}
          />
        ) : (
          <div style={{ width: 64, height: 36, borderRadius: 4, background: "#f5f5f5" }} />
        ),
    },
    {
      title: "名称",
      dataIndex: "title",
      ellipsis: true,
      render: (v: string) => v || <Typography.Text type="secondary">—</Typography.Text>,
    },
    {
      title: "ID",
      dataIndex: "id",
      width: 160,
      render: (v: string) => <Typography.Text code>{v}</Typography.Text>,
    },
  ];

  return (
    <ProCard bordered={false}>
      <Space style={{ marginBottom: 16 }} wrap>
        <Button type="primary" icon={<PlusOutlined />} onClick={openCreate}>
          新建用户
        </Button>
        <Button icon={<ReloadOutlined />} onClick={() => void reload()} loading={loading}>
          刷新
        </Button>
        <Input
          allowClear
          placeholder="搜索用户名 / 展示名"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          style={{ width: 240 }}
        />
      </Space>

      <div ref={tableRef}>
        <Table<UserItem>
          rowKey="id"
          columns={columns}
          dataSource={filtered}
          loading={loading}
          pagination={{ pageSize: 20, showTotal: (t) => `共 ${t} 个用户` }}
          size="middle"
          scroll={{ x: 1640, y: bodyHeight }}
          locale={{ emptyText: <Empty description="暂无用户，点击「新建用户」创建" /> }}
        />
      </div>

      <Modal
        title={editing ? `编辑用户：${editing.username}` : "新建播放端用户"}
        open={modalOpen}
        width={640}
        confirmLoading={saving}
        onOk={() => void submit()}
        onCancel={() => setModalOpen(false)}
        maskClosable={false}
        keyboard={false}
        destroyOnHidden
        okText={editing ? "保存" : "创建"}
      >
        <Tabs
          activeKey={userModalTab}
          onChange={(key) => setUserModalTab(key as UserModalTab)}
          items={[
            {
              key: "basic",
              label: "基础信息",
              forceRender: true,
              children: (
                <Form<UserFormValues> form={form} layout="vertical" style={{ marginTop: 8 }}>
                  <Form.Item
                    name="username"
                    label="用户名"
                    tooltip="播放端登录账号（App 登录口径），3–32 位字母、数字、`.`、`_` 或 `-`"
                    rules={[
                      { required: true, message: "请输入用户名" },
                      { pattern: /^[a-zA-Z0-9._-]{3,32}$/, message: "3–32 位字母、数字、`.`、`_` 或 `-`" },
                    ]}
                  >
                    {editing ? (
                      <Input disabled placeholder="用户名创建后不可修改" />
                    ) : (
                      <Input placeholder="如：alice" maxLength={32} />
                    )}
                  </Form.Item>

                  {!editing && (
                    <Form.Item
                      name="password"
                      label="初始密码"
                      tooltip="bcrypt（cost 12）哈希后入库，仅本次写入，后续不可查看"
                      rules={[
                        { required: true, message: "请输入初始密码" },
                        { min: 8, message: "密码至少 8 位" },
                        { max: 72, message: "密码最多 72 个字符" },
                      ]}
                    >
                      <Input.Password
                        placeholder="至少 8 位"
                        maxLength={72}
                        autoComplete="new-password"
                        visibilityToggle={{
                          visible: createPwdVisible,
                          onVisibleChange: setCreatePwdVisible,
                        }}
                        addonAfter={
                          <Button icon={<ThunderboltOutlined />} onClick={fillRandomInitialPassword}>
                            随机生成
                          </Button>
                        }
                      />
                    </Form.Item>
                  )}

                  <Form.Item
                    name="display_name"
                    label="展示名"
                    tooltip="可选，留空默认与用户名一致，仅用于控制台展示"
                  >
                    <Input placeholder="可选，留空默认与用户名一致" maxLength={64} allowClear />
                  </Form.Item>

                  <Form.Item
                    name="status"
                    label="状态"
                    tooltip="封禁后分发端 login 直接拒绝，并立即吊销该用户全部未过期播放会话"
                  >
                    <Switch
                      checkedChildren="可用"
                      unCheckedChildren="封禁"
                      checked={Form.useWatch("status", form) === "ACTIVE"}
                      onChange={(checked) => form.setFieldValue("status", checked ? "ACTIVE" : "DISABLED")}
                    />
                  </Form.Item>
                </Form>
              ),
            },
            {
              key: "policy",
              label: "分发策略",
              forceRender: true,
              children: (
                <Form<PolicyFormValues> form={policyForm} layout="vertical" style={{ marginTop: 8 }}>
                  <Space size="large" wrap align="start">
                    <Form.Item
                      name="concurrency_mode"
                      label="并发"
                      tooltip="不限 = 不检查该用户的并发播放会话数"
                    >
                      <Select
                        style={{ width: 140 }}
                        options={[
                          { value: "limit", label: "按上限限制" },
                          { value: "unlimited", label: "不限" },
                        ]}
                      />
                    </Form.Item>
                    <Form.Item
                      name="max_concurrent_sessions"
                      label="并发播放上限"
                      tooltip="单用户同时可用的播放会话数，0 为不限"
                      rules={[
                        { required: true, message: "请填写并发上限" },
                        {
                          type: "number",
                          min: 0,
                          max: MAX_CONCURRENT_SESSIONS_MAX,
                          message: `0 – ${MAX_CONCURRENT_SESSIONS_MAX}`,
                        },
                      ]}
                    >
                      <InputNumber
                        min={0}
                        max={MAX_CONCURRENT_SESSIONS_MAX}
                        precision={0}
                        style={{ width: 140 }}
                        placeholder="0 = 不限"
                        disabled={concurrencyMode === "unlimited"}
                      />
                    </Form.Item>
                  </Space>

                  <Form.Item
                    name="media_types"
                    label="分发类型"
                    rules={[{ required: true, message: "至少选择一种媒资类型" }]}
                    tooltip="只选视频时该用户无法获取音频媒资，反之亦然"
                  >
                    <Select
                      mode="multiple"
                      options={[
                        { value: "VIDEO", label: "视频" },
                        { value: "AUDIO", label: "音频" },
                      ]}
                      placeholder="视频 / 音频"
                      onChange={(types: ("VIDEO" | "AUDIO")[]) => {
                        const selected: string[] = policyForm.getFieldValue("template_ids") ?? [];
                        const visible = new Set(
                          options.templates.filter((t) => types.includes(t.kind)).map((t) => t.id),
                        );
                        policyForm.setFieldValue("template_ids", selected.filter((id) => visible.has(id)));
                      }}
                    />
                  </Form.Item>

                  <Form.Item
                    name="list_mode"
                    label="允许播放范围"
                    tooltip="选择分类时包含该分类及其全部子分类"
                  >
                    <Select
                      options={[
                        { value: "all", label: "全部媒资" },
                        { value: "categories", label: "指定分类（含子分类）" },
                        { value: "media", label: "指定媒资" },
                        { value: "none", label: "不允许任何媒资" },
                      ]}
                    />
                  </Form.Item>

                  {listMode === "categories" && (
                    <Form.Item
                      name="category_ids"
                      label="可见分类"
                      rules={[{ required: true, message: "至少选择一个分类" }]}
                    >
                      <TreeSelect
                        treeData={categoryTree}
                        treeCheckable
                        allowClear
                        treeDefaultExpandAll
                        showCheckedStrategy={TreeSelect.SHOW_PARENT}
                        placeholder="选择分类（含子分类）"
                        style={{ width: "100%" }}
                      />
                    </Form.Item>
                  )}

                  {listMode === "media" && (
                    <Form.Item label="可播放媒资">
                      <Space wrap>
                        <Button icon={<VideoCameraOutlined />} onClick={openMediaPicker}>
                          选择媒资
                        </Button>
                        <Typography.Text type="secondary">
                          已选 {selectedMediaIds?.length ?? 0} 个
                        </Typography.Text>
                      </Space>
                    </Form.Item>
                  )}

                  <Form.Item
                    name="allow_list"
                    label="允许获取媒资列表"
                    valuePropName="checked"
                    tooltip="关闭后无法获取列表，不影响媒资播放"
                  >
                    <Switch />
                  </Form.Item>

                  <Form.Item
                    name="template_ids"
                    label="允许播放的转码产物"
                    tooltip="默认全部模板"
                  >
                    <Select
                      mode="multiple"
                      allowClear
                      placeholder="默认不限制"
                      options={templateOptions}
                      optionFilterProp="label"
                    />
                  </Form.Item>

                  <Form.Item
                    name="subtitles"
                    label="允许查看字幕"
                    valuePropName="checked"
                    tooltip="关闭后用户无法访问字幕"
                  >
                    <Switch />
                  </Form.Item>

                  <Form.Item
                    name="lyrics"
                    label="允许查看歌词"
                    valuePropName="checked"
                    tooltip="关闭后用户无法访问 TTML 歌词"
                  >
                    <Switch />
                  </Form.Item>

                  <Form.Item
                    name="allow_original"
                    label="允许访问未转码媒资"
                    valuePropName="checked"
                    tooltip="开启后可获取未转码的原视频 / 原音频文件"
                  >
                    <Switch />
                  </Form.Item>
                </Form>
              ),
            },
          ]}
        />
      </Modal>

      <Modal
        title="选择媒资"
        open={mediaPickerOpen}
        width={860}
        onOk={confirmMediaPicker}
        onCancel={() => setMediaPickerOpen(false)}
        maskClosable={false}
        keyboard={false}
        destroyOnHidden
        okText="确定"
      >
        <Table<MediaOption>
          rowKey="id"
          columns={mediaColumns}
          dataSource={options.media}
          rowSelection={{
            selectedRowKeys: mediaPickerSelected,
            onChange: (keys) => setMediaPickerSelected(keys as string[]),
          }}
          pagination={{ pageSize: 10, showTotal: (t) => `共 ${t} 个媒资` }}
          size="small"
          scroll={{ y: 420 }}
          locale={{ emptyText: <Empty description="暂无媒资" /> }}
        />
      </Modal>

      <Modal
        title={`重置密码：${pwdTarget?.username ?? ""}`}
        open={pwdTargetOpen}
        width={460}
        confirmLoading={pwdSaving}
        onOk={() => void submitResetPassword()}
        onCancel={() => setPwdTargetOpen(false)}
        maskClosable={false}
        keyboard={false}
        destroyOnHidden
        okText="重置"
      >
        <Typography.Paragraph type="secondary" style={{ marginTop: 0, fontSize: 12 }}>
          重置后该用户未过期的播放会话将全部吊销（旧凭据签发的 JWT 立即失效，ADR-0007）：
          正在播放的客户端会中断，需用新密码重新登录。
        </Typography.Paragraph>
        <Form form={pwdForm} layout="vertical">
          <Form.Item
            name="password"
            label="新密码"
            rules={[
              { required: true, message: "请输入新密码" },
              { min: 8, message: "密码至少 8 位" },
              { max: 72, message: "密码最多 72 个字符" },
            ]}
          >
            <Input.Password
              placeholder="至少 8 位"
              maxLength={72}
              autoComplete="new-password"
              visibilityToggle={{
                visible: resetPwdVisible,
                onVisibleChange: setResetPwdVisible,
              }}
              addonAfter={
                <Button icon={<ThunderboltOutlined />} onClick={fillRandomNewPassword}>
                  随机生成
                </Button>
              }
            />
          </Form.Item>
          <Form.Item
            name="confirm"
            label="确认新密码"
            dependencies={["password"]}
            rules={[
              { required: true, message: "请再次输入新密码" },
              ({ getFieldValue }) => ({
                validator: (_rule, value: string) =>
                  !value || getFieldValue("password") === value
                    ? Promise.resolve()
                    : Promise.reject(new Error("两次输入的密码不一致")),
              }),
            ]}
          >
            <Input.Password placeholder="再次输入" maxLength={72} autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </ProCard>
  );
}
