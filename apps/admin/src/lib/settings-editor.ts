import { createHash } from "node:crypto";
import { getDb } from "@openvod/db";
import { SETTING_KEYS } from "@openvod/shared";
import { SETTINGS_GROUPS, type SettingsGroup, type SettingsEditorResponse } from "./settings-fields";
import { bustCache, isSecretSetting, normalizeSettingValue, settingFallback, SettingsError, wrapSecretValue } from "./settings";

export interface SettingRow { key: string; value: string; updatedAt: Date }
export interface SettingsTransaction {
  systemSetting: {
    findMany: () => Promise<SettingRow[]>;
    upsert: (args: { where: { key: string }; create: { key: string; value: string }; update: { value: string } }) => Promise<unknown>;
    deleteMany: (args: { where: { key: string } }) => Promise<unknown>;
  };
  auditLog: { create: (args: { data: Record<string, unknown> }) => Promise<unknown> };
}
export interface SettingsDatabase extends SettingsTransaction {
  $transaction: <T>(run: (tx: SettingsTransaction) => Promise<T>, options: { isolationLevel: "Serializable" }) => Promise<T>;
}
export interface SettingsEditorDeps {
  db: SettingsDatabase;
  env: Record<string, string | undefined>;
  wrapSecret: (plain: string) => string;
  invalidate: () => void;
}
const dependencies = (): SettingsEditorDeps => ({ db: getDb<SettingsDatabase>(), env: process.env, wrapSecret: wrapSecretValue, invalidate: bustCache });

export function settingsGroup(raw: unknown): SettingsGroup {
  if (typeof raw !== "string" || !Object.hasOwn(SETTINGS_GROUPS, raw)) throw new SettingsError("bad_request", "未知的设置分组");
  return raw as SettingsGroup;
}

// 任务设置的「转码推送模式」是一个复合字段（ADR-0029）：
//   resident / http / invoked → worker_mode=<value> + transcode_executor=worker
//   local                    → transcode_executor=admin（worker_mode 保持原值）
// 页面只看到 transcode_mode；revision 必须把两个真实键都算进去，否则底层改动不会被并发检测发现。
const TRANSCODE_MODE_KEY = "transcode_mode";
const TRANSCODE_MODE_CHOICES = ["resident", "http", "invoked", "local"] as const;

function fieldKeys(group: SettingsGroup): Set<string> {
  const keys = new Set(SETTINGS_GROUPS[group].fields.map((f) => f.key));
  if (keys.has(TRANSCODE_MODE_KEY)) {
    keys.add(SETTING_KEYS.workerMode);
    keys.add(SETTING_KEYS.transcodeExecutor);
  }
  return keys;
}

function effectiveValue(key: string, stored: Map<string, string>, env: SettingsEditorDeps["env"]): string {
  return stored.get(key) ?? settingFallback(key, env).value;
}

function transcodeModeView(
  stored: Map<string, string>,
  env: SettingsEditorDeps["env"],
): { value: string; source: "db" | "env" | "default"; overridden: boolean } {
  const executor = effectiveValue(SETTING_KEYS.transcodeExecutor, stored, env);
  const driverKey = executor === "admin" ? SETTING_KEYS.transcodeExecutor : SETTING_KEYS.workerMode;
  const raw = effectiveValue(driverKey, stored, env).toLowerCase();
  const value = executor === "admin" ? "local" : TRANSCODE_MODE_CHOICES.includes(raw as (typeof TRANSCODE_MODE_CHOICES)[number]) && raw !== "local" ? raw : "resident";
  return {
    value,
    source: stored.has(driverKey) ? "db" : settingFallback(driverKey, env).source,
    overridden: stored.has(SETTING_KEYS.workerMode) || stored.has(SETTING_KEYS.transcodeExecutor),
  };
}

/** 把页面上的复合选项展开成真实设置键；空值 = 清除两个底层覆盖，回退 env / 默认值。 */
function expandTranscodeMode(mode: string): Array<readonly [string, string]> {
  if (!mode) return [[SETTING_KEYS.transcodeExecutor, ""], [SETTING_KEYS.workerMode, ""]];
  if (mode === "local") return [[SETTING_KEYS.transcodeExecutor, "admin"]];
  return [[SETTING_KEYS.transcodeExecutor, "worker"], [SETTING_KEYS.workerMode, mode]];
}

function revision(group: SettingsGroup, rows: SettingRow[]): string {
  const keys = fieldKeys(group);
  const state = rows.filter((row) => keys.has(row.key)).sort((a, b) => a.key.localeCompare(b.key))
    .map((row) => [row.key, row.value, row.updatedAt.toISOString()]);
  // 包含密钥时哈希的是随机 IV 的密文，绝不哈希/暴露明文口令。
  return createHash("sha256").update(JSON.stringify(state)).digest("hex");
}

function view(group: SettingsGroup, rows: SettingRow[], env: SettingsEditorDeps["env"]): SettingsEditorResponse {
  const stored = new Map(rows.map((r) => [r.key, r.value]));
  return {
    group, revision: revision(group, rows), restart_required: [],
    fields: SETTINGS_GROUPS[group].fields.map((field) => {
      if (field.key === TRANSCODE_MODE_KEY) {
        const virtual = transcodeModeView(stored, env);
        return {
          key: field.key, label: field.label, value: virtual.value, source: virtual.source,
          secret: false, configured: true, overridden: virtual.overridden,
        };
      }
      const fallback = settingFallback(field.key, env);
      const overridden = stored.has(field.key);
      const value = overridden ? stored.get(field.key)! : fallback.value;
      const secret = isSecretSetting(field.key);
      return { key: field.key, label: field.label, value: secret ? null : value, source: overridden ? "db" : fallback.source, secret, configured: Boolean(value), overridden };
    }),
  };
}

export async function readSettingsEditor(rawGroup: unknown, deps = dependencies()): Promise<SettingsEditorResponse> {
  const group = settingsGroup(rawGroup);
  // 编辑侧读取失败须明确报错，不能展示回退值后误覆盖真实配置。
  return view(group, await deps.db.systemSetting.findMany(), deps.env);
}

function checkEffective(group: SettingsGroup, values: Map<string, string>, env: SettingsEditorDeps["env"]) {
  const get = (key: string) => values.get(key) ?? settingFallback(key, env).value;
  if (group === "playback") {
    if (Number(get("playback_manifest_ttl_sec")) > Number(get("playback_session_ttl_sec"))) {
      throw new SettingsError("bad_request", "清单签名有效期不能超过播放会话有效期（含环境变量回退值）");
    }
  }
  if (group === "storage") {
    for (const key of ["s3_endpoint", "s3_bucket", "s3_access_key_id", "s3_secret_access_key"]) {
      if (!get(key)) throw new SettingsError("bad_request", "存储端点、桶、Access Key ID 和 Secret Access Key 不能为空；清除覆盖前请先配置环境变量兜底");
    }
  }
  if (group === "delivery") {
    // 签名方式组合校验（ADR-0019，「分发设置」组）：cdn_url_auth 必须配齐加速域名 + 边缘密钥；
    // custom 提示需先注册提供者（分发端启动 / 刷新时会再校验一次，blob.New 报错保留旧配置）
    const signMode = get("storage_sign_mode") || "s3_presign";
    if (signMode === "cdn_url_auth") {
      if (!get("storage_cdn_base_url")) {
        throw new SettingsError("bad_request", "cdn_url_auth 模式必须配置存储加速域名（签名 URL 的 host）");
      }
      if (!get("storage_cdn_auth_key")) {
        throw new SettingsError("bad_request", "cdn_url_auth 模式必须配置 CDN 边缘鉴权密钥（与 CDN 控制台一致）");
      }
    }
    // 方式 D 的两个参数名不能相同（否则生成 URL 出现重复 query 键，CDN 侧行为未定义）
    const tokenParam = get("storage_cdn_auth_token_param") || "token";
    const timeParam = get("storage_cdn_auth_time_param") || "t";
    if (tokenParam === timeParam) {
      throw new SettingsError("bad_request", "方式 D 的签名参数名与时间戳参数名不能相同");
    }
  }
  if (group === "security") {
    for (const key of ["better_auth_secret", "url_sign_key_hex"]) {
      if (!get(key)) throw new SettingsError("bad_request", "管理端会话密钥和播放签名密钥不能清空；请先配置环境变量兜底");
    }
  }
  if (group === "login") {
    if (get("oidc_issuer") && (!get("oidc_client_id") || !get("oidc_client_secret"))) {
      throw new SettingsError("bad_request", "启用 OIDC 需要同时配置 Issuer、Client ID 和 Client Secret");
    }
  }
}

export async function saveSettingsEditor(
  body: unknown,
  actor: { id: string; ip: string | null },
  deps = dependencies(),
): Promise<SettingsEditorResponse> {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new SettingsError("bad_request", "请求体必须是 JSON 对象");
  const input = body as Record<string, unknown>;
  if (Object.keys(input).some((key) => !["group", "revision", "values"].includes(key))) throw new SettingsError("bad_request", "请求包含未定义字段");
  const group = settingsGroup(input.group);
  if (typeof input.revision !== "string" || !/^[a-f0-9]{64}$/.test(input.revision)) throw new SettingsError("bad_request", "缺少有效配置版本，请重新加载页面");
  if (!input.values || typeof input.values !== "object" || Array.isArray(input.values)) throw new SettingsError("bad_request", "values 必须是设置键值对象");
  const allowed = fieldKeys(group);
  const entries = Object.entries(input.values).flatMap(([key, raw]) => {
    if (!allowed.has(key)) throw new SettingsError("bad_request", "包含未登记或不属于当前分组的设置键");
    if (allowed.has(TRANSCODE_MODE_KEY) && (key === SETTING_KEYS.workerMode || key === SETTING_KEYS.transcodeExecutor)) {
      throw new SettingsError("bad_request", "请通过转码推送模式设置");
    }
    if (key !== TRANSCODE_MODE_KEY) return [[key, normalizeSettingValue(key, raw)] as const];
    if (raw !== null && typeof raw !== "string") throw new SettingsError("bad_request", "转码推送模式必须是字符串");
    const mode = String(raw ?? "").trim().toLowerCase();
    if (mode && !(TRANSCODE_MODE_CHOICES as readonly string[]).includes(mode)) {
      throw new SettingsError("bad_request", "转码推送模式必须是常驻轮询 / HTTP 唤醒 / 异步函数 / 本机转码之一");
    }
    return expandTranscodeMode(mode).map(([realKey, value]) => [realKey, normalizeSettingValue(realKey, value)] as const);
  });
  if (!entries.length) throw new SettingsError("bad_request", "没有需要保存的修改");
  try {
    const result = await deps.db.$transaction(async (tx) => {
      const before = await tx.systemSetting.findMany();
      if (revision(group, before) !== input.revision) throw new SettingsError("bad_request", "设置已被其他管理员修改，请重新加载后再保存", 409);
      const effective = new Map(before.map((row) => [row.key, row.value]));
      for (const [key, value] of entries) {
        if (!value) normalizeSettingValue(key, settingFallback(key, deps.env).value);
        if (value) effective.set(key, value); else effective.delete(key);
      }
      checkEffective(group, effective, deps.env);
      // 校验全部通过后再生成密文、写入，避免失败时留下半套配置。
      const changes: Array<{ key: string; action: string; value: string }> = [];
      for (const [key, plain] of entries) {
        if (plain) {
          const value = isSecretSetting(key) ? deps.wrapSecret(plain) : plain;
          await tx.systemSetting.upsert({ where: { key }, create: { key, value }, update: { value } });
        } else await tx.systemSetting.deleteMany({ where: { key } });
        changes.push({ key, action: plain ? "set" : "reset", value: isSecretSetting(key) ? "[redacted]" : plain });
      }
      await tx.auditLog.create({ data: {
        actorType: "admin_user", actorId: actor.id, action: "settings.update", target: group, ip: actor.ip,
        detail: { changes },
      } });
      return view(group, await tx.systemSetting.findMany(), deps.env);
    }, { isolationLevel: "Serializable" });
    deps.invalidate();
    return result;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && ["P2002", "P2034"].includes(String(error.code))) {
      throw new SettingsError("bad_request", "设置保存冲突，请重新加载后再试", 409);
    }
    throw error;
  }
}

/** 与 Cookie 会话配套的写请求防护；信任来源使用保存前的配置。 */
export function checkSettingsOrigin(req: Request, adminBaseUrl: string): void {
  if (req.headers.get("sec-fetch-site") === "cross-site") throw new SettingsError("forbidden", "请从管理端页面提交设置", 403);
  const origin = req.headers.get("origin");
  let expected: string;
  try { expected = new URL(adminBaseUrl || req.url).origin; } catch { throw new SettingsError("forbidden", "管理端地址配置不正确", 403); }
  const requestOrigin = new URL(req.url).origin;
  const forwardedSameSite = req.headers.get("sec-fetch-site") === "same-origin";
  // CNB 网关会重写 Origin 协议，允许同源请求的 http 等同体（与现有 auth 规则一致）。
  if (!origin || origin === "null") {
    if (forwardedSameSite) return;
  } else if (origin === expected || (forwardedSameSite && (origin === requestOrigin || origin === expected.replace(/^https:/, "http:")))) return;
  throw new SettingsError("forbidden", "请求来源与管理端地址不一致", 403);
}

export async function settingsRequestBody(req: Request): Promise<unknown> {
  if (req.headers.get("content-type")?.split(";")[0].trim() !== "application/json") throw new SettingsError("bad_request", "请求必须使用 application/json", 415);
  if (!req.body) throw new SettingsError("bad_request", "请求体不能为空");
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 64 * 1024) { await reader.cancel(); throw new SettingsError("bad_request", "设置请求不能超过 64 KiB", 413); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw new SettingsError("bad_request", "JSON 格式不正确"); }
}
