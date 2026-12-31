"use client";

import { CopyOutlined, ReloadOutlined, RobotOutlined, SaveOutlined, UndoOutlined } from "@ant-design/icons";
import { Alert, App as AntApp, Badge, Button, Card, Form, Input, InputNumber, Modal, Select, Space, Switch, Tag, theme, Tooltip, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildCustomSignerPrompt } from "@/lib/custom-signer-prompt";
import {
  SETTINGS_GROUPS,
  type SettingField,
  type SettingFormValues,
  type SettingsEditorResponse,
  type SettingsGroup,
  type SettingsSection,
} from "@/lib/settings-fields";

type FormValues = SettingFormValues;
type SnapshotField = SettingsEditorResponse["fields"][number];
type Confirmation = { kind: "reload" } | { kind: "discard" } | { kind: "clear-secret"; field: SettingField } | null;

const SOURCE_LABELS = { db: "控制台", env: "环境变量", default: "默认值" } as const;
const LABEL_COL = { xs: { span: 24 }, sm: { span: 8 }, md: { span: 7 }, lg: { span: 6 }, xl: { span: 5 } };
const WRAPPER_COL = { xs: { span: 24 }, sm: { span: 16 }, md: { span: 17 }, lg: { span: 18 }, xl: { span: 19 } };

function snapshotValues(snapshot: SettingsEditorResponse): FormValues {
  return Object.fromEntries(snapshot.fields.map((field) => [field.key, field.secret ? "" : field.value ?? ""]));
}

function changedValues(
  snapshot: SettingsEditorResponse | null,
  values: FormValues,
  clearedSecrets: Set<string>,
): Record<string, string> {
  if (!snapshot) return {};
  const changes: Record<string, string> = {};
  for (const field of snapshot.fields) {
    const value = String(values[field.key] ?? "");
    if (field.secret) {
      // 空密码输入框始终表示保持原值；只有单独确认清除后才发送空串。
      if (clearedSecrets.has(field.key)) changes[field.key] = "";
      else if (value !== "") changes[field.key] = value;
    } else if (value !== (field.value ?? "")) {
      changes[field.key] = value;
    }
  }
  return changes;
}

function NumberSettingInput({
  value,
  onChange,
  min,
  max,
  presets,
  disabled,
}: {
  value?: string | number | null;
  onChange?: (v: number | string | null) => void;
  min?: number;
  max?: number;
  presets?: Array<{ label: string; value: number }>;
  disabled?: boolean;
}) {
  const input = (
    <InputNumber
      min={min}
      max={max}
      precision={0}
      placeholder="留空回退环境变量或默认值"
      value={value ?? ""}
      onChange={(next) => onChange?.(next ?? "")}
      disabled={disabled}
      style={{ width: "100%", maxWidth: presets?.length ? 560 : 280 }}
    />
  );
  if (!presets?.length) return input;
  return (
    <div style={{ maxWidth: 560 }}>
      {input}
      <Space wrap size={8} style={{ marginTop: 8 }}>
        {presets.map((preset) => (
          <Button
            key={preset.value}
            size="small"
            type={value !== "" && value != null && Number(value) === preset.value ? "primary" : "default"}
            disabled={disabled}
            onClick={() => onChange?.(preset.value)}
          >
            {preset.label}
          </Button>
        ))}
      </Space>
    </div>
  );
}

/** Switch 接 Form.Item 的字符串值模型（"true" / "false" / ""），避免表单注入 value 覆盖 checked */
function BooleanSettingInput({ value, onChange, disabled }: { value?: string | number | null; onChange?: (v: string) => void; disabled?: boolean }) {
  return (
    <Switch
      checked={String(value ?? "") === "true"}
      checkedChildren="启用"
      unCheckedChildren="关闭"
      disabled={disabled}
      onChange={(checked) => onChange?.(checked ? "true" : "false")}
    />
  );
}

export function SettingsManager({ group = "playback" }: { group?: SettingsGroup }) {
  const definition = SETTINGS_GROUPS[group];
  const fieldMap = new Map<string, SettingField>(definition.fields.map((field) => [field.key, field]));
  const { message } = AntApp.useApp();
  const { token } = theme.useToken();
  const [form] = Form.useForm<FormValues>();
  const [snapshot, setSnapshot] = useState<SettingsEditorResponse | null>(null);
  const [values, setValues] = useState<FormValues>({});
  const [clearedSecrets, setClearedSecrets] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const loadController = useRef<AbortController | null>(null);
  // 自定义签名提供者（ADR-0019）：提示词弹窗（仅 delivery 组 custom 模式）
  const [promptOpen, setPromptOpen] = useState(false);
  const [promptProvider, setPromptProvider] = useState("custom");
  const [promptNotes, setPromptNotes] = useState("");

  const applySnapshot = useCallback((next: SettingsEditorResponse) => {
    const nextValues = snapshotValues(next);
    setSnapshot(next);
    setValues(nextValues);
    setClearedSecrets(new Set());
    setConflict(false);
    setSaveError("");
  }, []);

  useEffect(() => {
    // 首次加载完成后 Form 才挂载，避免向尚未连接的 useForm 实例写值。
    if (snapshot) form.setFieldsValue(snapshotValues(snapshot));
  }, [form, snapshot]);

  const load = useCallback(async () => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    setLoading(true);
    setLoadError("");
    try {
      const response = await fetch(`/api/admin/settings?group=${group}`, {
        cache: "no-store",
        signal: controller.signal,
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || !body || body.group !== group || !Array.isArray(body.fields)) {
        throw new Error(body?.error?.message ?? "加载系统设置失败");
      }
      applySnapshot(body);
    } catch (error) {
      if (!controller.signal.aborted) {
        setLoadError(error instanceof Error ? error.message : "加载系统设置失败，请检查网络后重试");
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [applySnapshot, group]);

  useEffect(() => {
    void load();
    return () => loadController.current?.abort();
  }, [load]);

  const changes = changedValues(snapshot, values, clearedSecrets);
  const changeCount = Object.keys(changes).length;
  const disabled = loading || saving;

  useEffect(() => {
    if (!changeCount) return;
    const beforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [changeCount]);

  const reload = () => {
    if (changeCount) setConfirmation({ kind: "reload" });
    else void load();
  };

  const setFieldValue = (key: string, value: string | number) => {
    form.setFieldValue(key, value);
    setValues((current) => ({ ...current, [key]: value }));
  };

  const resetField = (field: SettingField) => {
    const snapField = snapshot?.fields.find((entry) => entry.key === field.key);
    const next = field.type === "secret" ? "" : snapField?.value ?? "";
    form.setFieldValue(field.key, next);
    setValues((current) => ({ ...current, [field.key]: next }));
    setClearedSecrets((current) => {
      const nextSet = new Set(current);
      nextSet.delete(field.key);
      return nextSet;
    });
  };

  const discardChanges = () => {
    if (!snapshot) return;
    const nextValues = snapshotValues(snapshot);
    form.setFieldsValue(nextValues);
    setValues(nextValues);
    setClearedSecrets(new Set());
  };

  const save = async () => {
    if (!snapshot || conflict) return;
    // 条件收起的字段草稿一并计入，保证保存结果与底部未保存计数一致
    const currentValues: FormValues = { ...values, ...form.getFieldsValue(true) };
    const updates = changedValues(snapshot, currentValues, clearedSecrets);
    if (!Object.keys(updates).length) return;
    setSaving(true);
    setSaveError("");
    try {
      const response = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ group, revision: snapshot.revision, values: updates }),
      });
      const body = await response.json().catch(() => null);
      if (response.status === 409) {
        setConflict(true);
        setSaveError("设置已被其他管理员修改。你的草稿已保留，请重新加载最新配置后再编辑保存。");
        return;
      }
      if (!response.ok || !body || body.group !== group || !Array.isArray(body.fields)) {
        throw new Error(body?.error?.message ?? "保存系统设置失败");
      }
      applySnapshot(body);
      void message.success("设置已保存");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "保存失败，请检查网络后重试");
    } finally {
      setSaving(false);
    }
  };

  const confirmAction = () => {
    if (confirmation?.kind === "reload") void load();
    if (confirmation?.kind === "discard") discardChanges();
    if (confirmation?.kind === "clear-secret") {
      const key = confirmation.field.key;
      setFieldValue(key, "");
      setClearedSecrets((current) => new Set([...current, key]));
    }
    setConfirmation(null);
  };

  const renderInput = (field: SettingField, current: SnapshotField) => {
    if (field.type === "secret") {
      return (
        <Input.Password
          autoComplete="new-password"
          placeholder={current.configured ? "已配置，留空表示不修改" : "未配置，请输入"}
          disabled={disabled || clearedSecrets.has(field.key)}
          style={{ maxWidth: 560 }}
        />
      );
    }
    if (field.type === "number") {
      return <NumberSettingInput min={field.min} max={field.max} presets={field.presets} />;
    }
    if (field.type === "boolean") {
      return <BooleanSettingInput />;
    }
    if (field.type === "enum") {
      return (
        <Select
          style={{ maxWidth: 560 }}
          options={[
            ...(field.options ?? []),
            { value: "", label: "回退环境变量或默认值" },
          ]}
        />
      );
    }
    return <Input placeholder={field.placeholder ?? "留空回退环境变量或默认值"} allowClear autoComplete="off" style={{ maxWidth: 560 }} />;
  };

  const renderSectionAlert = (section: SettingsSection) => {
    if (section.key === "mode" && group === "worker" && String(values["transcode_mode"] ?? "") === "local") {
      return (
        <Alert
          type="info"
          showIcon
          message="已选择本机转码"
          description="任务由当前管理端执行，不需要 Worker；管理端要留足临时磁盘，且只保留一个实例。"
          style={{ marginBottom: 20 }}
        />
      );
    }
    if (section.key === "custom-signer" && group === "delivery" && String(values["storage_sign_mode"] ?? "") === "custom") {
      return (
        <Alert
          type="warning"
          showIcon
          message="已选择自定义签名提供者"
          description="需先实现并注册签名算法再重新部署，否则签名请求会报错。"
          action={
            <Button size="small" icon={<RobotOutlined />} onClick={() => {
              setPromptProvider(String(values["storage_custom_signer"] ?? "") || "custom");
              setPromptOpen(true);
            }}>生成 Agent 提示词</Button>
          }
          style={{ marginBottom: 20 }}
        />
      );
    }
    if (section.key === "cdn-auth" && group === "delivery") {
      return (
        <Alert
          type="info"
          showIcon
          message="切换前先配好 CDN"
          description="CDN 控制台要开私有回源与 Token 鉴权，鉴权方式、密钥、有效时长要和本页一致，缓存时间不超过签名窗口；否则链接全部被拒。"
          style={{ marginBottom: 20 }}
        />
      );
    }
    return null;
  };

  const renderField = (field: SettingField) => {
    const current = snapshot?.fields.find((entry) => entry.key === field.key);
    if (!current) return null;
    const changed = Object.hasOwn(changes, field.key);
    const clearing = clearedSecrets.has(field.key);
    return (
      <Form.Item
        key={field.key}
        name={field.key}
        label={
          <Space size={8}>
            <span>{field.label}</span>
            {changed && <Tooltip title="此项有未保存修改"><Badge status="warning" /></Tooltip>}
          </Space>
        }
        rules={field.type === "number" ? [{
          validator: (_, value) => {
            if (value === "" || value === null || value === undefined) return Promise.resolve();
            const number = Number(value);
            return Number.isInteger(number) && (field.min === undefined || number >= field.min) && (field.max === undefined || number <= field.max)
              ? Promise.resolve()
              : Promise.reject(new Error(`请输入 ${field.min}–${field.max} 的整数`));
          },
        }] : undefined}
        extra={
          <div>
            {field.help && <div>{field.help}</div>}
            {clearing && (
              <div style={{ marginTop: 6 }}>
                <Space wrap size={8}>
                  <Typography.Text type="warning">保存后会删掉控制台里的密钥，改用环境变量。</Typography.Text>
                  <Button size="small" type="link" style={{ padding: 0, height: "auto" }} disabled={disabled} onClick={() => resetField(field)}>取消清除</Button>
                </Space>
              </div>
            )}
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6 }}>
              <Tag color={current.source === "db" ? "blue" : undefined} style={{ marginInlineEnd: 0 }}>
                {SOURCE_LABELS[current.source]}
              </Tag>
              {current.secret && (
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {current.configured ? "已配置" : "未配置"}
                </Typography.Text>
              )}
              {changed && (
                <Tag color="orange" style={{ marginInlineEnd: 0 }}>
                  {changes[field.key] === "" ? "保存后回退" : "未保存"}
                </Tag>
              )}
              {changed && (
                <Button type="link" size="small" disabled={disabled} style={{ padding: 0, height: "auto" }} onClick={() => resetField(field)}>
                  撤销此项修改
                </Button>
              )}
              {!clearing && current.overridden && (
                <Button
                  type="link"
                  size="small"
                  disabled={disabled}
                  style={{ padding: 0, height: "auto" }}
                  onClick={() => field.type === "secret" ? setConfirmation({ kind: "clear-secret", field }) : setFieldValue(field.key, "")}
                >
                  移除控制台配置
                </Button>
              )}
            </div>
          </div>
        }
      >
        {renderInput(field, current)}
      </Form.Item>
    );
  };

  const sections: SettingsSection[] = definition.sections;
  const visibleSections = sections.filter((section) => !section.visibleWhen || section.visibleWhen(values));

  return (
    <div style={{ width: "100%", maxWidth: group === "login" ? undefined : 1080 }}>
      {(loadError || saveError) && (
        <Space direction="vertical" size={12} style={{ width: "100%", marginBottom: 16 }}>
          {loadError && (
            <Alert
              type="error"
              showIcon
              message={loadError}
              action={<Button size="small" onClick={reload} disabled={disabled}>重试</Button>}
            />
          )}
          {saveError && (
            <Alert
              type={conflict ? "warning" : "error"}
              showIcon
              message={saveError}
              action={conflict ? <Button size="small" onClick={reload} disabled={disabled}>重新加载</Button> : undefined}
            />
          )}
        </Space>
      )}

      {loading && !snapshot ? (
        <Space direction="vertical" size={16} style={{ width: "100%" }}>
          <Card loading />
          <Card loading />
        </Space>
      ) : snapshot ? (
        <Form<FormValues>
          form={form}
          layout="horizontal"
          labelAlign="left"
          colon={false}
          labelCol={LABEL_COL}
          wrapperCol={WRAPPER_COL}
          disabled={disabled}
          onFinish={() => void save()}
          onValuesChange={(changed: FormValues) => {
            setValues((current) => ({ ...current, ...form.getFieldsValue(true) }));
            setClearedSecrets((current) => {
              if (!current.size) return current;
              const next = new Set(current);
              for (const [key, value] of Object.entries(changed)) {
                if (String(value ?? "") !== "") next.delete(key);
              }
              return next;
            });
          }}
          requiredMark={false}
          scrollToFirstError
        >
          <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
            {visibleSections.map((section) => (
              <Card key={section.key} title={section.title} className="settings-section-card">
                {renderSectionAlert(section)}
                {section.fields
                  .map((key) => fieldMap.get(key))
                  .filter((field): field is SettingField => Boolean(field))
                  .filter((field) => !field.visibleWhen || field.visibleWhen(values))
                  .map(renderField)}
              </Card>
            ))}
          </div>

          <div
            style={{
              position: "sticky",
              bottom: 16,
              zIndex: 20,
              marginTop: 16,
              padding: "12px 20px",
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              background: token.colorBgContainer,
              border: `1px solid ${changeCount ? token.colorWarningBorder : token.colorBorderSecondary}`,
              borderRadius: token.borderRadiusLG,
              boxShadow: token.boxShadowSecondary,
            }}
          >
            <Typography.Text type={changeCount ? "warning" : "secondary"}>
              {changeCount ? `${changeCount} 项修改尚未保存` : "暂无未保存修改"}
            </Typography.Text>
            <Space wrap>
              <Button icon={<ReloadOutlined />} onClick={reload} loading={loading} disabled={saving}>
                重新加载
              </Button>
              <Button
                icon={<UndoOutlined />}
                disabled={!changeCount || disabled}
                onClick={() => setConfirmation({ kind: "discard" })}
              >
                放弃修改
              </Button>
              <Button
                type="primary"
                icon={<SaveOutlined />}
                loading={saving}
                disabled={loading || !changeCount || conflict}
                onClick={() => form.submit()}
              >
                保存设置
              </Button>
            </Space>
          </div>
        </Form>
      ) : null}

      <Modal
        open={confirmation !== null}
        title={
          confirmation?.kind === "clear-secret"
            ? `移除${confirmation.field.label}的控制台配置？`
            : confirmation?.kind === "discard"
              ? "放弃所有未保存修改？"
              : "重新加载并放弃草稿？"
        }
        onOk={confirmAction}
        onCancel={() => setConfirmation(null)}
        okText={
          confirmation?.kind === "clear-secret"
            ? "确认移除"
            : confirmation?.kind === "discard"
              ? "放弃修改"
              : "放弃草稿并加载"
        }
        cancelText="保留当前内容"
        okButtonProps={{ danger: true }}
      >
        {confirmation?.kind === "clear-secret"
          ? "保存后改用环境变量里的值；环境变量也没配，依赖它的功能会不可用。"
          : confirmation?.kind === "discard"
            ? "所有未保存的修改都会恢复为当前已生效的值。"
            : "未保存的修改会被最新配置覆盖。"}
      </Modal>
      <Modal
        open={promptOpen}
        title="自定义签名提供者 · Agent 提示词"
        onCancel={() => setPromptOpen(false)}
        footer={
          <Space>
            <Button
              icon={<CopyOutlined />}
              onClick={() => {
                const prompt = buildCustomSignerPrompt({
                  providerName: promptProvider,
                  algorithmNotes: promptNotes,
                });
                void navigator.clipboard?.writeText(prompt);
              }}
            >复制提示词</Button>
            <Button type="primary" onClick={() => setPromptOpen(false)}>完成</Button>
          </Space>
        }
        width={860}
      >
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Typography.Paragraph type="secondary" style={{ marginBottom: 0 }}>
            可以补充你的 CDN 鉴权算法说明，留空也行。提示词里写明了 TS 与 Go 两侧的实现契约和测试要求，
            不包含密钥等敏感信息；复制给编码助手即可生成实现代码。
          </Typography.Paragraph>
          <Input
            value={promptProvider}
            onChange={(e) => setPromptProvider(e.target.value)}
            placeholder="custom"
            addonBefore="提供者名"
          />
          <Input.TextArea
            value={promptNotes}
            onChange={(e) => setPromptNotes(e.target.value)}
            placeholder="例如：我的 CDN 是 XXX，URL 形态 https://cdn/{路径}?token={md5(...)}，过期 1 小时；算法细节…"
            autoSize={{ minRows: 3, maxRows: 8 }}
          />
          <Input.TextArea
            readOnly
            value={buildCustomSignerPrompt({ providerName: promptProvider, algorithmNotes: promptNotes })}
            autoSize={{ minRows: 10, maxRows: 22 }}
            style={{ fontFamily: "monospace", fontSize: 12 }}
          />
        </Space>
      </Modal>
    </div>
  );
}
