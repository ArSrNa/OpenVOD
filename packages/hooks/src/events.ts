// 生命周期事件注册表（ADR-0027）：纯常量 + 纯函数，admin 客户端与 worker 都可安全引用。
// 注意：本文件不得 import 任何 Node 内置模块；需要 child_process 的执行逻辑在 ./runner。
import {
  HOOK_EVENT_MODULE,
  HOOK_EVENT_NAMES,
  type HookEventName,
  type HookModule,
} from "@openvod/shared";

export type { HookEventName, HookModule };

/** 事件在哪个进程里执行：媒资事件在 admin，转码事件在 worker（ADR-0027 §1） */
export type HookEventProcess = "admin" | "worker";

/** 可用变量键（实际环境变量名见 HOOK_VARIABLE_DEFS[key].env） */
export type HookVariableKey =
  | "event"
  | "eventName"
  | "eventId"
  | "dedupeKey"
  | "occurredAt"
  | "mediaId"
  | "mediaTitle"
  | "mediaType"
  | "filename"
  | "sourceKey"
  | "sourceSize"
  | "jobId"
  | "jobStatus"
  | "templateId"
  | "templateName"
  | "outputPrefix"
  | "error"
  | "attempt"
  | "changes"
  | "durationMs"
  | "width"
  | "height"
  | "probeKey"
  | "trackId"
  | "trackLabel"
  | "trackLang"
  | "trackAction"
  | "isDefault"
  | "contentVersion"
  | "visibleTemplateIds"
  | "defaultTemplateId"
  | "productObjects"
  | "productBytes"
  | "userId"
  | "username"
  | "userDisplayName"
  | "userStatus"
  | "revokedSessions"
  | "payload";

export interface HookVariableDef {
  env: string;
  label: string;
  description: string;
  example: string;
}

export const HOOK_VARIABLE_DEFS: Record<HookVariableKey, HookVariableDef> = {
  event: {
    env: "OPENVOD_EVENT",
    label: "事件名",
    description: "触发本次脚本的事件名",
    example: "media.upload.completed",
  },
  eventName: {
    env: "OPENVOD_EVENT_NAME",
    label: "中文名称",
    description: "该事件的中文名称",
    example: "上传成功",
  },
  eventId: {
    env: "OPENVOD_EVENT_ID",
    label: "事件 ID",
    description: "每次事件唯一；消费方用它去重",
    example: "evt_8f14e45fceea",
  },
  dedupeKey: {
    env: "OPENVOD_DEDUPE_KEY",
    label: "稳定去重键",
    description: "语义上重复的事件才提供；其它事件为空",
    example: "media.upload.completed:00001234",
  },
  occurredAt: {
    env: "OPENVOD_OCCURRED_AT",
    label: "发生时间",
    description: "ISO 8601 时间",
    example: "2026-12-02T10:00:00.000Z",
  },
  mediaId: {
    env: "OPENVOD_MEDIA_ID",
    label: "媒资 ID",
    description: "媒资主键",
    example: "00001234",
  },
  mediaTitle: {
    env: "OPENVOD_MEDIA_TITLE",
    label: "媒资标题",
    description: "管理端展示名，可被重命名",
    example: "发布会",
  },
  mediaType: {
    env: "OPENVOD_MEDIA_TYPE",
    label: "媒资类型",
    description: "VIDEO 或 AUDIO",
    example: "VIDEO",
  },
  filename: {
    env: "OPENVOD_FILENAME",
    label: "文件名",
    description: "取媒资标题（不保留上传时的原始文件名）",
    example: "发布会",
  },
  sourceKey: {
    env: "OPENVOD_SOURCE_KEY",
    label: "对象键",
    description: "源片对象路径，扩展名从这里取",
    example: "original/00001234.mp4",
  },
  sourceSize: {
    env: "OPENVOD_SOURCE_SIZE",
    label: "源片字节数",
    description: "上传成功时的对象大小；上传开始 / 失败时可能为空",
    example: "12345678",
  },
  jobId: {
    env: "OPENVOD_JOB_ID",
    label: "任务 ID",
    description: "转码任务主键",
    example: "job_5f2c1a",
  },
  jobStatus: {
    env: "OPENVOD_JOB_STATUS",
    label: "任务状态",
    description: "触发时刻的任务状态",
    example: "DONE",
  },
  templateId: {
    env: "OPENVOD_TEMPLATE_ID",
    label: "模板 ID",
    description: "转码任务快照或产物事件里的模板 ID",
    example: "tpl_720p",
  },
  templateName: {
    env: "OPENVOD_TEMPLATE_NAME",
    label: "模板名称",
    description: "任务快照里的模板名称",
    example: "720p 标准",
  },
  outputPrefix: {
    env: "OPENVOD_OUTPUT_PREFIX",
    label: "产物前缀",
    description: "产物对象键前缀（proceed/{媒资}/{模板}/）",
    example: "proceed/00001234/tpl_720p",
  },
  error: {
    env: "OPENVOD_ERROR",
    label: "错误信息",
    description: "失败 / 取消原因；成功时为空",
    example: "ffmpeg 退出码 1",
  },
  attempt: {
    env: "OPENVOD_ATTEMPT",
    label: "尝试次数",
    description: "任务行 attempts；管理端重启会清零",
    example: "1",
  },
  changes: {
    env: "OPENVOD_CHANGES",
    label: "变更字段",
    description: "本次变更的字段名，逗号分隔（媒资 / 用户更新事件）",
    example: "title,category_id",
  },
  durationMs: {
    env: "OPENVOD_DURATION_MS",
    label: "时长（毫秒）",
    description: "元数据就绪时的时长；未知为空",
    example: "123456",
  },
  width: {
    env: "OPENVOD_WIDTH",
    label: "视频宽度",
    description: "元数据就绪时的主视频流宽度；纯音频为空",
    example: "1920",
  },
  height: {
    env: "OPENVOD_HEIGHT",
    label: "视频高度",
    description: "元数据就绪时的主视频流高度；纯音频为空",
    example: "1080",
  },
  probeKey: {
    env: "OPENVOD_PROBE_KEY",
    label: "元数据对象键",
    description: "ffprobe 原始输出的对象路径",
    example: "metadata/00001234/probe.json",
  },
  trackId: {
    env: "OPENVOD_TRACK_ID",
    label: "轨道 ID",
    description: "字幕 / 歌词轨道主键",
    example: "cmueca653000191r0p1l7vctq",
  },
  trackLabel: {
    env: "OPENVOD_TRACK_LABEL",
    label: "轨道名称",
    description: "字幕 / 歌词轨道的展示名",
    example: "简体中文",
  },
  trackLang: {
    env: "OPENVOD_TRACK_LANG",
    label: "轨道语言",
    description: "字幕语言（BCP-47）；歌词为空",
    example: "zh-CN",
  },
  trackAction: {
    env: "OPENVOD_TRACK_ACTION",
    label: "轨道变更动作",
    description: "created / updated / deleted / content_replaced",
    example: "created",
  },
  isDefault: {
    env: "OPENVOD_IS_DEFAULT",
    label: "是否默认轨",
    description: "true / false",
    example: "true",
  },
  contentVersion: {
    env: "OPENVOD_CONTENT_VERSION",
    label: "内容版本号",
    description: "轨道内容版本；文本覆盖会 +1",
    example: "2",
  },
  visibleTemplateIds: {
    env: "OPENVOD_VISIBLE_TEMPLATE_IDS",
    label: "展示模板 ID",
    description: "逗号分隔；空 = 未限制（全部展示）",
    example: "tpl_720p,tpl_1080p",
  },
  defaultTemplateId: {
    env: "OPENVOD_DEFAULT_TEMPLATE_ID",
    label: "默认模板 ID",
    description: "媒资级默认模板；空 = 回退全局默认",
    example: "tpl_720p",
  },
  productObjects: {
    env: "OPENVOD_PRODUCT_OBJECTS",
    label: "删除对象数",
    description: "本次删除的产物对象数量",
    example: "12",
  },
  productBytes: {
    env: "OPENVOD_PRODUCT_BYTES",
    label: "删除字节数",
    description: "本次删除的产物对象总字节数",
    example: "12345678",
  },
  userId: {
    env: "OPENVOD_USER_ID",
    label: "用户 ID",
    description: "播放端用户主键",
    example: "cmueca653000191r0p1l7vctq",
  },
  username: {
    env: "OPENVOD_USERNAME",
    label: "用户名",
    description: "播放端登录名",
    example: "alice",
  },
  userDisplayName: {
    env: "OPENVOD_USER_DISPLAY_NAME",
    label: "用户展示名",
    description: "可空",
    example: "Alice",
  },
  userStatus: {
    env: "OPENVOD_USER_STATUS",
    label: "用户状态",
    description: "ACTIVE / DISABLED",
    example: "ACTIVE",
  },
  revokedSessions: {
    env: "OPENVOD_REVOKED_SESSIONS",
    label: "吊销会话数",
    description: "本次操作吊销的播放会话数；不涉及会话的事件为空",
    example: "2",
  },
  payload: {
    env: "OPENVOD_PAYLOAD",
    label: "完整 payload",
    description: "与 stdin 相同的 JSON",
    example: '{"version":1,...}',
  },
};

export interface HookEventMeta {
  event: HookEventName;
  label: string;
  module: HookModule;
  process: HookEventProcess;
  description: string;
  /** 是否出现在「事件管理」菜单；false 的事件仍可通过 API 绑定 */
  inFirstVersion: boolean;
  /** 该事件会提供的变量（环境变量始终全部存在，缺失为空串） */
  variables: HookVariableKey[];
}

const BASE_MEDIA_VARIABLES: HookVariableKey[] = [
  "event",
  "eventName",
  "eventId",
  "occurredAt",
  "mediaId",
  "mediaTitle",
  "mediaType",
  "filename",
  "sourceKey",
  "payload",
];

const BASE_TRANSCODE_VARIABLES: HookVariableKey[] = [
  "event",
  "eventName",
  "eventId",
  "occurredAt",
  "mediaId",
  "mediaTitle",
  "mediaType",
  "jobId",
  "jobStatus",
  "templateId",
  "templateName",
  "attempt",
  "payload",
];

const BASE_USER_VARIABLES: HookVariableKey[] = [
  "event",
  "eventName",
  "eventId",
  "occurredAt",
  "userId",
  "username",
  "userDisplayName",
  "userStatus",
  "payload",
];

export const HOOK_EVENT_META = {
  "media.upload.started": {
    event: "media.upload.started",
    label: "上传开始",
    module: "media",
    process: "admin",
    description: "upload/init 成功、预签名 PUT 已签发后触发（不代表字节已上传）",
    inFirstVersion: true,
    variables: BASE_MEDIA_VARIABLES,
  },
  "media.upload.completed": {
    event: "media.upload.completed",
    label: "上传成功",
    module: "media",
    process: "admin",
    description: "upload/complete 通过 HEAD 确认对象存在后触发",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "dedupeKey", "sourceSize"],
  },
  "media.upload.failed": {
    event: "media.upload.failed",
    label: "上传失败",
    module: "media",
    process: "admin",
    description: "前端上报非取消原因后触发；浏览器崩溃 / 断网时无法补发",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "sourceSize", "error"],
  },
  "media.upload.aborted": {
    event: "media.upload.aborted",
    label: "上传取消",
    module: "media",
    process: "admin",
    description: "用户主动取消上传；与失败分开",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "error"],
  },
  "media.updated": {
    event: "media.updated",
    label: "媒资更新",
    module: "media",
    process: "admin",
    description: "重命名、描述、标签、分类或自定义上传时间保存成功后触发",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "changes"],
  },
  "media.metadata.ready": {
    event: "media.metadata.ready",
    label: "元数据就绪",
    module: "media",
    process: "admin",
    description: "ffprobe 摘要写回媒资后触发；手动重跑会再次触发",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "durationMs", "width", "height", "probeKey"],
  },
  "media.subtitle.changed": {
    event: "media.subtitle.changed",
    label: "字幕变更",
    module: "media",
    process: "admin",
    description: "字幕轨道新建、更新、删除或文本覆盖后触发",
    inFirstVersion: true,
    variables: [
      ...BASE_MEDIA_VARIABLES,
      "trackId",
      "trackLabel",
      "trackLang",
      "trackAction",
      "isDefault",
      "contentVersion",
    ],
  },
  "media.lyrics.changed": {
    event: "media.lyrics.changed",
    label: "歌词变更",
    module: "media",
    process: "admin",
    description: "歌词轨道新建、更新、删除或文本覆盖后触发",
    inFirstVersion: true,
    variables: [
      ...BASE_MEDIA_VARIABLES,
      "trackId",
      "trackLabel",
      "trackAction",
      "isDefault",
      "contentVersion",
    ],
  },
  "media.product_settings.updated": {
    event: "media.product_settings.updated",
    label: "产物展示变更",
    module: "media",
    process: "admin",
    description: "媒资的产物展示范围或默认产物保存后触发",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "visibleTemplateIds", "defaultTemplateId"],
  },
  "media.products.deleted": {
    event: "media.products.deleted",
    label: "产物删除",
    module: "media",
    process: "admin",
    description: "删除某个模板的转码产物后触发；只删存储对象，不动密钥与任务历史",
    inFirstVersion: true,
    variables: [...BASE_MEDIA_VARIABLES, "templateId", "productObjects", "productBytes"],
  },
  "media.deleted": {
    event: "media.deleted",
    label: "媒资删除",
    module: "media",
    process: "admin",
    description: "媒资删除成功后触发",
    inFirstVersion: true,
    variables: BASE_MEDIA_VARIABLES,
  },
  "transcode.started": {
    event: "transcode.started",
    label: "转码发起",
    module: "transcode",
    process: "worker",
    description: "worker 认领任务并进入 PROBING 后触发",
    inFirstVersion: true,
    variables: BASE_TRANSCODE_VARIABLES,
  },
  "transcode.completed": {
    event: "transcode.completed",
    label: "转码结束",
    module: "transcode",
    process: "worker",
    description: "任务落库为 DONE 后触发",
    inFirstVersion: true,
    variables: [...BASE_TRANSCODE_VARIABLES, "dedupeKey", "outputPrefix"],
  },
  "transcode.failed": {
    event: "transcode.failed",
    label: "转码失败",
    module: "transcode",
    process: "worker",
    description: "任务落库为 FAILED 后触发（含超重试上限的收尾）",
    inFirstVersion: true,
    variables: [...BASE_TRANSCODE_VARIABLES, "error"],
  },
  "transcode.cancelled": {
    event: "transcode.cancelled",
    label: "转码取消",
    module: "transcode",
    process: "worker",
    description:
      "任务被取消；执行中取消由 worker 派发，排队任务被管理端直接取消时由 admin 派发",
    inFirstVersion: true,
    variables: [...BASE_TRANSCODE_VARIABLES, "error"],
  },
  "user.created": {
    event: "user.created",
    label: "用户创建",
    module: "user",
    process: "admin",
    description: "播放端用户创建成功后触发",
    inFirstVersion: true,
    variables: BASE_USER_VARIABLES,
  },
  "user.updated": {
    event: "user.updated",
    label: "用户更新",
    module: "user",
    process: "admin",
    description: "播放端用户信息、状态或分发策略保存成功后触发",
    inFirstVersion: true,
    variables: [...BASE_USER_VARIABLES, "changes", "revokedSessions"],
  },
  "user.sessions.revoked": {
    event: "user.sessions.revoked",
    label: "会话吊销",
    module: "user",
    process: "admin",
    description: "该用户全部播放会话被吊销后触发（封禁 / 重置密码 / 手动吊销）",
    inFirstVersion: true,
    variables: [...BASE_USER_VARIABLES, "revokedSessions"],
  },
  "user.deleted": {
    event: "user.deleted",
    label: "用户删除",
    module: "user",
    process: "admin",
    description: "播放端用户删除成功后触发；播放会话随用户级联删除",
    inFirstVersion: true,
    variables: [...BASE_USER_VARIABLES, "revokedSessions"],
  },
} satisfies Record<HookEventName, HookEventMeta>;

/** 菜单里的事件（顺序即界面顺序） */
export const HOOK_FIRST_VERSION_EVENTS: HookEventName[] = HOOK_EVENT_NAMES.filter(
  (event) => HOOK_EVENT_META[event].inFirstVersion,
);

/** 按模块取首版事件；模块内顺序固定 */
export function hookEventsForModule(module: HookModule): HookEventName[] {
  return HOOK_FIRST_VERSION_EVENTS.filter((event) => HOOK_EVENT_META[event].module === module);
}

export function isHookEventName(value: unknown): value is HookEventName {
  return typeof value === "string" && (HOOK_EVENT_NAMES as readonly string[]).includes(value);
}

export function hookEventModule(event: HookEventName): HookModule {
  return HOOK_EVENT_META[event].module ?? HOOK_EVENT_MODULE[event];
}

/**
 * 校验一组触发类型：非空、去重、同一模块（ADR-0027：一个 Hook 只能绑定同一模块）。
 * 返回中文错误信息；合法返回 null。
 */
export function validateHookEvents(events: readonly string[]): string | null {
  if (!events.length) return "至少选择一个触发类型";
  if (new Set(events).size !== events.length) return "触发类型不能重复";
  if (!events.every(isHookEventName)) return "包含未知的触发类型";
  const modules = new Set(events.map((event) => hookEventModule(event as HookEventName)));
  if (modules.size > 1) return "一个事件只能绑定同一模块的触发类型（转码事件 / 媒资事件 / 用户事件）";
  return null;
}

// ---- payload 契约（version 1，字段只增不改，ADR-0027 §2） ----

export interface HookPayloadMedia {
  id: string;
  title: string;
  type: string;
}

export interface HookPayloadUpload {
  filename: string;
  source_key: string;
  size?: number;
}

export interface HookPayloadTranscode {
  job_id: string;
  status: string;
  template_id: string;
  template_name: string;
  attempt: number;
}

export interface HookPayloadVariant {
  name: string;
  width: number;
  height: number;
  files: number;
}

export interface HookPayloadOutput {
  prefix: string;
  variants?: HookPayloadVariant[];
  encrypted?: boolean;
}

export interface HookPayloadMetadata {
  probe_key: string;
  container?: string | null;
  duration_ms?: number | null;
  width?: number | null;
  height?: number | null;
  video_codec?: string | null;
}

export type HookTrackAction = "created" | "updated" | "deleted" | "content_replaced";

export interface HookPayloadTrack {
  action: HookTrackAction;
  track_id: string;
  label: string;
  is_default?: boolean;
  /** 字幕语言；歌词为空 */
  lang?: string;
  bytes?: number;
  content_version?: number;
}

export interface HookPayloadProductSettings {
  visible_template_ids: string[] | null;
  default_template_id: string | null;
}

export interface HookPayloadProductDeleted {
  template_id: string;
  objects: number;
  bytes: number;
}

export interface HookPayloadUser {
  id: string;
  username: string;
  display_name?: string | null;
  status?: string;
  max_concurrent_sessions?: number;
  concurrency_mode?: string;
  revoked_sessions?: number;
}

export interface HookEventPayload {
  version: 1;
  event: HookEventName;
  event_id: string;
  dedupe_key?: string;
  occurred_at: string;
  media?: HookPayloadMedia;
  upload?: HookPayloadUpload;
  transcode?: HookPayloadTranscode;
  output?: HookPayloadOutput;
  changes?: string[];
  metadata?: HookPayloadMetadata;
  subtitle?: HookPayloadTrack;
  lyrics?: HookPayloadTrack;
  product_settings?: HookPayloadProductSettings;
  product_deleted?: HookPayloadProductDeleted;
  user?: HookPayloadUser;
  error?: string;
}

export type MediaEventName =
  | "media.upload.started"
  | "media.upload.completed"
  | "media.upload.failed"
  | "media.upload.aborted"
  | "media.deleted";

interface MediaPayloadBaseInput {
  mediaId: string;
  title: string;
  mediaType: string;
  sourceKey?: string | null;
  eventId?: string;
  occurredAt?: string;
}

function buildMediaBasePayload(
  event: HookEventName,
  input: MediaPayloadBaseInput,
): HookEventPayload {
  const payload: HookEventPayload = {
    version: 1,
    event,
    event_id: input.eventId ?? newEventId(),
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    media: {
      id: input.mediaId,
      title: input.title,
      type: input.mediaType,
    },
  };
  payload.upload = { filename: input.title, source_key: input.sourceKey ?? "" };
  return payload;
}

export interface UploadEventInput extends MediaPayloadBaseInput {
  event: MediaEventName;
  sourceKey: string;
  size?: number | null;
  error?: string | null;
}

/** 上传 / 媒资删除事件 payload；filename 固定取 title（Q1：不保留原始文件名） */
export function buildUploadPayload(input: UploadEventInput): HookEventPayload {
  const payload = buildMediaBasePayload(input.event, input);
  if (input.size != null) {
    payload.upload = { ...payload.upload!, size: input.size };
  }
  if (input.event === "media.upload.completed") {
    payload.dedupe_key = `media.upload.completed:${input.mediaId}`;
  }
  if (input.error) payload.error = input.error;
  return payload;
}

export type MediaLifecycleEventName =
  | "media.updated"
  | "media.metadata.ready"
  | "media.subtitle.changed"
  | "media.lyrics.changed"
  | "media.product_settings.updated"
  | "media.products.deleted";

export interface MediaEventInput extends MediaPayloadBaseInput {
  event: MediaLifecycleEventName;
  changes?: string[];
  metadata?: HookPayloadMetadata;
  subtitle?: HookPayloadTrack;
  lyrics?: HookPayloadTrack;
  productSettings?: HookPayloadProductSettings;
  productDeleted?: HookPayloadProductDeleted;
}

/** 媒资更新 / 元数据 / 字幕 / 歌词 / 产物事件 payload；只放摘要，不放正文 */
export function buildMediaEventPayload(input: MediaEventInput): HookEventPayload {
  const payload = buildMediaBasePayload(input.event, input);
  if (input.changes?.length) payload.changes = input.changes;
  if (input.metadata) payload.metadata = input.metadata;
  if (input.subtitle) payload.subtitle = input.subtitle;
  if (input.lyrics) payload.lyrics = input.lyrics;
  if (input.productSettings) payload.product_settings = input.productSettings;
  if (input.productDeleted) payload.product_deleted = input.productDeleted;
  return payload;
}

export type UserEventName =
  | "user.created"
  | "user.updated"
  | "user.sessions.revoked"
  | "user.deleted";

export interface UserEventInput {
  event: UserEventName;
  userId: string;
  username: string;
  displayName?: string | null;
  status?: string;
  maxConcurrentSessions?: number;
  concurrencyMode?: string;
  changes?: string[];
  revokedSessions?: number;
  eventId?: string;
  occurredAt?: string;
}

/** 播放端用户事件 payload；不含口令、哈希或会话凭据 */
export function buildUserPayload(input: UserEventInput): HookEventPayload {
  const payload: HookEventPayload = {
    version: 1,
    event: input.event,
    event_id: input.eventId ?? newEventId(),
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    user: {
      id: input.userId,
      username: input.username,
    },
  };
  if (input.displayName !== undefined) payload.user!.display_name = input.displayName;
  if (input.status) payload.user!.status = input.status;
  if (input.maxConcurrentSessions !== undefined) {
    payload.user!.max_concurrent_sessions = input.maxConcurrentSessions;
  }
  if (input.concurrencyMode) payload.user!.concurrency_mode = input.concurrencyMode;
  if (input.changes?.length) payload.changes = input.changes;
  if (input.revokedSessions !== undefined) {
    payload.user!.revoked_sessions = input.revokedSessions;
  }
  return payload;
}

export interface TranscodeEventInput {
  event: "transcode.started" | "transcode.completed" | "transcode.failed" | "transcode.cancelled";
  jobId: string;
  jobStatus: string;
  mediaId: string;
  mediaTitle: string;
  mediaType: string;
  templateId: string;
  templateName: string;
  attempt: number;
  outputPrefix?: string | null;
  variants?: HookPayloadVariant[];
  encrypted?: boolean;
  error?: string | null;
  eventId?: string;
  occurredAt?: string;
}

export function buildTranscodePayload(input: TranscodeEventInput): HookEventPayload {
  const payload: HookEventPayload = {
    version: 1,
    event: input.event,
    event_id: input.eventId ?? newEventId(),
    occurred_at: input.occurredAt ?? new Date().toISOString(),
    media: {
      id: input.mediaId,
      title: input.mediaTitle,
      type: input.mediaType,
    },
    transcode: {
      job_id: input.jobId,
      status: input.jobStatus,
      template_id: input.templateId,
      template_name: input.templateName,
      attempt: input.attempt,
    },
  };
  if (input.event === "transcode.completed") {
    payload.dedupe_key = `transcode.completed:${input.jobId}`;
    if (input.outputPrefix) {
      payload.output = { prefix: input.outputPrefix };
      if (input.variants) payload.output.variants = input.variants;
      if (input.encrypted !== undefined) payload.output.encrypted = input.encrypted;
    }
  }
  if (input.error) payload.error = input.error;
  return payload;
}

function newEventId(): string {
  const uuid =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `evt_${uuid.replace(/-/g, "").slice(0, 20)}`;
}

/** 测试用 mock payload（事件注册表里固定示例，不查业务表） */
export function buildMockPayload(event: HookEventName): HookEventPayload {
  const occurredAt = new Date().toISOString();
  if (event.startsWith("transcode.")) {
    return buildTranscodePayload({
      event: event as TranscodeEventInput["event"],
      jobId: "job_mock_0001",
      jobStatus:
        event === "transcode.started"
          ? "PROBING"
          : event === "transcode.completed"
            ? "DONE"
            : event === "transcode.failed"
              ? "FAILED"
              : "CANCELLED",
      mediaId: "00000000",
      mediaTitle: "示例媒资",
      mediaType: "VIDEO",
      templateId: "tpl_mock_720p",
      templateName: "示例模板 720p",
      attempt: 1,
      outputPrefix: "proceed/00000000/tpl_mock_720p",
      variants: [{ name: "720p", width: 1280, height: 720, files: 3 }],
      encrypted: true,
      error:
        event === "transcode.failed"
          ? "示例错误：ffmpeg 退出码 1"
          : event === "transcode.cancelled"
            ? "示例原因：用户取消"
            : null,
      eventId: "evt_mock_transcode",
      occurredAt,
    });
  }
  if (event.startsWith("user.")) {
    return buildUserPayload({
      event: event as UserEventName,
      userId: "user_mock_0001",
      username: "demo",
      displayName: "示例用户",
      status: "ACTIVE",
      maxConcurrentSessions: 2,
      concurrencyMode: "limit",
      changes: event === "user.updated" ? ["display_name"] : undefined,
      revokedSessions:
        event === "user.sessions.revoked" || event === "user.deleted" ? 3 : undefined,
      eventId: "evt_mock_user",
      occurredAt,
    });
  }

  const mediaBase = {
    mediaId: "00000000",
    title: "示例媒资",
    mediaType: "VIDEO",
    sourceKey: "original/00000000.mp4",
    eventId: "evt_mock_media",
    occurredAt,
  };
  switch (event) {
    case "media.updated":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        changes: ["title", "tags"],
      });
    case "media.metadata.ready":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        metadata: {
          probe_key: "metadata/00000000/probe.json",
          container: "mov,mp4,m4a,3gp,3g2,mj2",
          duration_ms: 123456,
          width: 1920,
          height: 1080,
          video_codec: "h264",
        },
      });
    case "media.subtitle.changed":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        subtitle: {
          action: "created",
          track_id: "cm_mock_subtitle",
          lang: "zh-CN",
          label: "简体中文",
          is_default: true,
          bytes: 1234,
          content_version: 1,
        },
      });
    case "media.lyrics.changed":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        lyrics: {
          action: "content_replaced",
          track_id: "cm_mock_lyrics",
          label: "主题曲",
          is_default: true,
          bytes: 2345,
          content_version: 2,
        },
      });
    case "media.product_settings.updated":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        productSettings: {
          visible_template_ids: ["tpl_mock_720p", "tpl_mock_1080p"],
          default_template_id: "tpl_mock_720p",
        },
      });
    case "media.products.deleted":
      return buildMediaEventPayload({
        event,
        ...mediaBase,
        productDeleted: {
          template_id: "tpl_mock_720p",
          objects: 12,
          bytes: 12345678,
        },
      });
    default:
      return buildUploadPayload({
        event: event as MediaEventName,
        ...mediaBase,
        size: 12345678,
        error:
          event === "media.upload.failed"
            ? "示例错误：对象存储写入失败"
            : event === "media.upload.aborted"
              ? "cancelled"
              : null,
      });
  }
}
