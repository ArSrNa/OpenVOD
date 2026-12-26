// API 契约唯一真相源（ADR-0001 / ADR-0010）
// zod schema → JSON Schema（scripts/gen-json.ts）→ Go struct（scripts/gen-go.sh，quicktype）
// 生成物提交入库，CI 以 `bun run check:contracts-go` 门禁防漂移。

import { z } from "zod";
import {
  ERROR_CODES,
  HOOK_DELIVERY_STATUSES,
  HOOK_EVENT_MODULE,
  HOOK_EVENT_NAMES,
  HOOK_LIMITS,
  HOOK_RUN_AS,
  HOOK_RUNTIMES,
  LYRICS_LABEL_MAX,
  MEDIA_CATEGORY_DESCRIPTION_MAX,
  MEDIA_CATEGORY_NAME_MAX,
  MEDIA_CATEGORY_SORT_MAX,
  MEDIA_CUSTOM_METADATA_KEY_MAX,
  MEDIA_CUSTOM_METADATA_MAX_ENTRIES,
  MEDIA_CUSTOM_METADATA_VALUE_MAX,
  MEDIA_DESCRIPTION_MAX,
  MEDIA_TAGS_MAX,
  MEDIA_TAG_LENGTH_MAX,
  SUBTITLE_LABEL_MAX,
  TEMPLATE_ID_PATTERN,
  WATERMARK_ANCHORS,
  WATERMARK_TEXT_MAX,
  WATERMARK_BLEND_MODES,
  WATERMARK_DESCRIPTION_MAX,
  WATERMARK_FONTS,
  WATERMARK_NAME_MAX,
  WATERMARK_OFFSET_MAX,
  WATERMARK_SHADOW_OFFSET_MAX,
} from "@openvod/shared";

// ---- 错误信封（ADR-0010：失败统一 { error: { code, message } }） ----
export const ErrorCode = z.enum(ERROR_CODES);
export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
  }),
});

// ---- 登录（ADR-0007：分发端签发 JWT） ----
export const LoginRequest = z.object({
  username: z.string().min(1),
  password: z.string().min(1),
});

export const LoginResponse = z.object({
  access_token: z.string(),
  token_type: z.literal("Bearer"),
  expires_in: z.number().int(),
  kid: z.string(),
});

// ---- 媒体元数据（ADR-0010） ----

/** 媒资类型（ADR-0023）：决定上传格式、转码模板与播放器形态 */
export const MEDIA_TYPES = ["VIDEO", "AUDIO"] as const;

export const MediaSubtitleDTO = z.object({
  id: z.string(),
  lang: z.string(), // BCP-47
  /** 上传来源格式（ADR-0024）；内容恒为 WebVTT */
  source_format: z.enum(["VTT", "SRT", "LRC"]),
  label: z.string(),
  is_default: z.boolean(),
});

/** 播放链路字幕轨道（play 返回；spec.md §7.5）：url 为带 typ=v 签名 token 的 .vtt 地址 */
export const PlaybackSubtitleDTO = MediaSubtitleDTO.extend({
  url: z.string(),
});

/** TTML 歌词轨（ADR-0024）：多轨按独立 ID 区分，不按语言 */
export const MediaLyricsDTO = z.object({
  id: z.string(),
  label: z.string(),
  is_default: z.boolean(),
});

/**
 * 播放链路歌词轨（play 返回）：url 为带 typ=l 签名 token 的 .ttml 地址。
 * meta title 避免与 MediaDetail 的内联 Lyric 在 Go 同包重名（同 PlaybackSubtitle 处理）。
 */
export const PlaybackLyricsDTO = MediaLyricsDTO.extend({
  url: z.string(),
}).meta({ title: "PlaybackLyric" });

/**
 * 播放链路可用模板产物（play 返回；spec.md §11.1）：「清晰度」选项 = 存储实际存在的模板子树
 * （`proceed/{id}/{templateId}/`，「有什么放什么」；旧布局 / 无产物为 `[]`）。
 * `.meta` 内联 title 让 quicktype 生成 Go 类型名 `PlaybackTemplate` —— 否则会与
 * `PlaybackTemplateDTO` 在同一个 Go 包里逻辑重复命名别扭（同 PlaybackSubtitle 处理）。
 */
export const PlaybackTemplateDTO = z
  .object({
    /** 模板 ID（cuid 形状）；即 play 请求 template_id 的可用取值 */
    id: z.string(),
    /** transcode_templates.name 当前名称（非任务快照）；模板行已删除（历史产物）为 null */
    name: z.string().nullable(),
    /** 该媒资的有效默认产物（媒资级默认 → 全局默认模板；未指定 template_id 时自动加载这套，spec.md §6.3） */
    is_default: z.boolean(),
  })
  .meta({ title: "PlaybackTemplate" });

export const MediaListItem = z.object({
  id: z.string(),
  title: z.string(),
  /** 媒资类型（ADR-0023） */
  media_type: z.enum(MEDIA_TYPES),
  poster_url: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  /** 自定义元数据公开白名单（`category` / `description` / `tags`，spec.md §8.4；ADR-0004 media.customData） */
  custom: z.record(z.string(), z.unknown()).nullable(),
});

export const MediaDetail = MediaListItem.extend({
  status: z.string(),
  /** 系统 probe 元数据摘要（时长/分辨率/编码，来自 ffprobe，ADR-0008） */
  probe: z
    .object({
      width: z.number().int().nullable(),
      height: z.number().int().nullable(),
      video_codec: z.string().nullable(),
      audio_codec: z.string().nullable(),
      /** 音频流专属字段（ADR-0023）；视频媒资可能为 null */
      audio_profile: z.string().nullable(),
      sample_rate: z.number().int().nullable(),
      channels: z.number().int().nullable(),
      channel_layout: z.string().nullable(),
      bitrate_bps: z.number().int().nullable(),
    })
    .nullable(),
  subtitles: z.array(MediaSubtitleDTO),
  /** TTML 歌词轨（ADR-0024）；视频媒资恒为空数组 */
  lyrics: z.array(MediaLyricsDTO),
  playable: z.boolean(),
});

// ---- 播放会话（ADR-0006 / 0007） ----
export const PlaybackRequest = z.object({
  /** 同媒资未过期会话默认复用；true 则强制新会话 */
  force_new: z.boolean().optional(),
  /** 指定播放哪套模板产物（proceed/{id}/{templateId}/）；省略时自动选择：唯一产物直接用，多套取默认模板产物 */
  template_id: z.string().nullable().optional(),
});

export const PlaybackResponse = z.object({
  sid: z.string(),
  /** 签名主清单 URL（分发端 token；query `t` 为清单 token，另带 `tpl` 指明模板产物） */
  manifest_url: z.string(),
  expires_at: z.string(), // ISO 8601
  /** 实际选用的模板产物 ID；旧布局产物（无模板段）为空字符串 */
  template_id: z.string(),
  /**
   * 就绪字幕轨道（含签名 URL；空数组 = 该媒资无字幕，spec.md §7.5）。
   * 内联 title 让 quicktype 生成 Go 类型名 `PlaybackSubtitle` —— 否则会与 MediaDetail
   * 内联出的 `Subtitle` 在同一个 Go 包里重名。
   */
  subtitles: z.array(PlaybackSubtitleDTO.meta({ title: "PlaybackSubtitle" })),
  /** 该媒资实际存在的模板产物列表（spec.md §11.1，恒为数组；旧布局为 `[]`）。清晰度切换用 */
  templates: z.array(PlaybackTemplateDTO),
  /** TTML 歌词轨（ADR-0024）；策略关闭时轨道的 url 为空字符串 */
  lyrics: z.array(PlaybackLyricsDTO),
});

export const PageQuery = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const PageResponse = z.object({
  items: z.array(MediaListItem),
  next_cursor: z.string().nullable(),
});

// ---- 转码模板（ADR-0014；管理端与 Worker 共用校验。Go 分发端不消费模板，
// 故本节 schema 不进 gen-json.ts 清单、不生成 Go struct） ----

/**
 * 分辨率档位：固定宽×高 / 自适应上限约束（intent.md「转码模板管理」规则 4：等比缩放）/
 * 保持原分辨率（2026-10-05 增）——恒取源分辨率、不缩放，是否执行由帧率 / 码率维度判定。
 */
export const TemplateResolution = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("fixed"),
    width: z.number().int().min(16).max(7680),
    height: z.number().int().min(16).max(4320),
  }),
  z.object({
    mode: z.literal("adaptive"),
    max_width: z.number().int().min(16).max(7680).optional(),
    max_height: z.number().int().min(16).max(4320).optional(),
  }),
  /** 保持原分辨率：无参数，编译期取源尺寸且不写 scale 滤镜（与「保持原视频配置」不同——仍重编码） */
  z.object({ mode: z.literal("source") }),
]);

/** x264/x265 速度档（ffmpeg preset） */
export const ENCODER_PRESETS = [
  "ultrafast",
  "superfast",
  "veryfast",
  "faster",
  "fast",
  "medium",
  "slow",
  "slower",
  "veryslow",
] as const;

/** 模板结构化参数（transcode_templates.params JSON 的形状；Worker 编译 argv 的唯一输入之一） */
export const TranscodeTemplateParams = z
  .object({
    /** ffmpeg 视频编码器（v1 主用 x264/x265；keep_original 模板不重编码，忽略此字段） */
    codec: z.enum(["libx264", "libx265"]),
    /** 视频码率 kbps（与 crf 二选一，见 refine） */
    bitrate_kbps: z.number().int().min(100).max(200_000).optional(),
    /** CRF 恒定质量模式（x264/x265 语义 0–51） */
    crf: z.number().int().min(0).max(51).optional(),
    /** 目标帧率（降帧率用；省略 = 保持源帧率） */
    fps: z.number().int().min(1).max(240).optional(),
    preset: z.enum(ENCODER_PRESETS).optional(),
    /** 分辨率档位（≥1 条 = 单档或 ABR ladder；固定或自适应约束） */
    resolutions: z.array(TemplateResolution).min(1).max(10),
    /** 音频 AAC 码率 kbps */
    audio_bitrate_kbps: z.number().int().min(32).max(320).default(128),
  })
  .superRefine((v, ctx) => {
    if (v.bitrate_kbps != null && v.crf != null) {
      ctx.addIssue({
        code: "custom",
        message: "bitrate_kbps 与 crf 只能二选一",
        path: ["bitrate_kbps"],
      });
    }
    if (v.bitrate_kbps == null && v.crf == null) {
      ctx.addIssue({
        code: "custom",
        message: "bitrate_kbps 与 crf 必须提供其一",
        path: ["bitrate_kbps"],
      });
    }
    v.resolutions.forEach((r, i) => {
      if (r.mode === "adaptive" && r.max_width == null && r.max_height == null) {
        ctx.addIssue({
          code: "custom",
          message: "自适应分辨率至少提供 max_width 或 max_height",
          path: ["resolutions", i],
        });
      }
    });
  });

export const TEMPLATE_FORMATS = ["HLS"] as const;

/** 模板适用媒资类型（ADR-0023）：视频模板用 TranscodeTemplateParams；音频模板用 AudioTemplateParams */
export const TEMPLATE_KINDS = ["VIDEO", "AUDIO"] as const;

/**
 * 音频模板参数（ADR-0023）：单档 AAC，无分辨率 / 帧率 / 水印 / keep_original。
 * WAV/FLAC 等无损源转 AAC 只为统一格式与码率；加密开关仍由模板 encrypt 决定。
 */
export const AudioTemplateParams = z.object({
  codec: z.literal("aac"),
  bitrate_kbps: z.number().int().min(32).max(320),
  sample_rate: z.number().int().min(8000).max(192000).optional(),
  channels: z.number().int().min(1).max(8).optional(),
});

/** 模板 DTO（API 输出形状；keep_original=true 时 params 可为 null —— 只加密流程无重编码参数） */
export const TranscodeTemplateDTO = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  kind: z.enum(TEMPLATE_KINDS),
  keep_original: z.boolean(),
  encrypt: z.boolean(),
  format: z.enum(TEMPLATE_FORMATS),
  params: TranscodeTemplateParams.nullable(),
  is_default: z.boolean(),
  /** 关联的水印模板 ID（spec.md §10.4；null = 不烧录水印；keep_original=true 时恒为 null） */
  watermark_id: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** 模板字段基础对象（无默认值；create 附加默认值，update 取 partial —— zod v4 禁止对带 refine 的 schema 调 .partial()） */
const TranscodeTemplateInput = z.object({
  name: z.string().trim().min(1, "模板名不能为空").max(100),
  description: z.string().max(500).optional(),
  kind: z.enum(TEMPLATE_KINDS),
  keep_original: z.boolean(),
  encrypt: z.boolean(),
  format: z.enum(TEMPLATE_FORMATS),
  /** 视频模板用 TranscodeTemplateParams；音频模板用 AudioTemplateParams（ADR-0023） */
  params: z.union([TranscodeTemplateParams, AudioTemplateParams]).optional(),
  is_default: z.boolean(),
  /** 关联水印模板（透传字段；显式 null = 解除关联；缺省 = 不修改） */
  watermark_id: z.string().min(1).nullable().optional(),
});

/**
 * keep_original（只加密，`-c copy`）与水印烧录互斥：无法在不解码的情况下叠加画面。
 * 任务发起侧再拦一次（spec.md §10.4「模板保存与任务发起两层校验」）。
 */
const assertNoWatermarkOnKeepOriginal = (v: { keep_original: boolean; watermark_id?: string | null }) =>
  !v.keep_original || v.watermark_id == null;

export const CreateTranscodeTemplateRequest = TranscodeTemplateInput.extend({
  kind: z.enum(TEMPLATE_KINDS).default("VIDEO"),
  keep_original: z.boolean().default(false),
  encrypt: z.boolean().default(false),
  format: z.enum(TEMPLATE_FORMATS).default("HLS"),
  is_default: z.boolean().default(false),
})
  .refine((v) => v.keep_original || v.params != null, {
    message: "非保持原视频模板必须提供 params",
    path: ["params"],
  })
  .refine(assertNoWatermarkOnKeepOriginal, {
    message: "「保持原视频配置」不重编码，无法烧录水印（请关闭保持原视频或取消水印关联）",
    path: ["watermark_id"],
  })
  .refine((v) => v.kind !== "AUDIO" || !v.keep_original, {
    message: "音频模板不支持「保持原视频配置」",
    path: ["keep_original"],
  })
  .refine((v) => v.kind !== "AUDIO" || v.watermark_id == null, {
    message: "音频模板不能关联水印",
    path: ["watermark_id"],
  })
  .refine((v) => v.kind !== "AUDIO" || v.params?.codec === "aac", {
    message: "音频模板必须提供 AAC 编码参数",
    path: ["params"],
  });

/** PATCH 语义：字段缺省 = 不修改（不带默认值，避免误改） */
export const UpdateTranscodeTemplateRequest = TranscodeTemplateInput.partial();

// ---- 水印模板（spec.md §10 / ADR-0018；管理端与 Worker 消费。Go 分发端不消费，
// 故本节 schema 不进 gen-json.ts 清单、不生成 Go struct） ----

// 常量自 @openvod/shared 导入（见文件头部 import），此处原样再导出供管理端 UI 复用
export { WATERMARK_ANCHORS, WATERMARK_BLEND_MODES, WATERMARK_FONTS };

/** 水印图片尺寸：显式像素宽高 或 占画面比例（宽 / 高分别按画面对应边的百分比；spec.md §10.1） */
export const WatermarkImageSize = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("pixels"),
    /** 两项给定时精确缩放（允许变形）；仅一项时按原图宽高比等比换算另一维 */
    width: z.number().int().min(1).max(7680).optional(),
    height: z.number().int().min(1).max(7680).optional(),
  }),
  z.object({
    mode: z.literal("percent"),
    /** 对应维 = 画面宽 / 高 × 百分比；仅一项时等比；两项时分别按对应边缩放（允许变形） */
    width: z.number().int().min(1).max(100).optional(),
    height: z.number().int().min(1).max(100).optional(),
  }),
]);

/** 文字水印字号：显式像素 或 输出高度百分比（spec.md §10.1） */
export const WatermarkTextSize = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("pixels"), size: z.number().int().min(4).max(512) }),
  z.object({ mode: z.literal("percent"), size: z.number().int().min(1).max(100) }),
]);

/** 文字阴影（可关闭）：颜色 + x / y 偏移（drawtext shadowcolor / shadowx / shadowy 语义） */
export const WatermarkShadow = z.object({
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "阴影颜色须为 #RRGGBB"),
  offset_x: z.number().int().min(-WATERMARK_SHADOW_OFFSET_MAX).max(WATERMARK_SHADOW_OFFSET_MAX),
  offset_y: z.number().int().min(-WATERMARK_SHADOW_OFFSET_MAX).max(WATERMARK_SHADOW_OFFSET_MAX),
});

/**
 * 水印参数（watermark_templates.params JSON 的形状，含 type 字面量自描述；
 * 快照自包含 —— 转码集成时随 template_snapshot 固化）。
 * 公共参数（anchor / 偏移 / opacity / blend）两类一致，专属参数按 type 判别。
 */
const watermarkCommon = {
  /** 九宫格锚点（spec.md §10.4 定位换算表） */
  anchor: z.enum(WATERMARK_ANCHORS),
  /** 锚点对齐后的带符号位移（x 正 = 右、y 正 = 下；右 / 下锚点常配负偏移做内边距） */
  offset_x: z.number().int().min(-WATERMARK_OFFSET_MAX).max(WATERMARK_OFFSET_MAX).default(0),
  offset_y: z.number().int().min(-WATERMARK_OFFSET_MAX).max(WATERMARK_OFFSET_MAX).default(0),
  /** 透明度 0–100（%），两种混合方式下均生效 */
  opacity: z.number().int().min(0).max(100).default(100),
  /** 混合方式：normal（标准 alpha 叠加）| overlay（Overlay 混合模式） */
  blend: z.enum(WATERMARK_BLEND_MODES).default("normal"),
} as const;

export const ImageWatermarkParams = z
  .object({ type: z.literal("image"), ...watermarkCommon, size: WatermarkImageSize })
  .superRefine((v, ctx) => {
    if (v.size.width == null && v.size.height == null) {
      ctx.addIssue({
        code: "custom",
        message: "水印尺寸至少提供宽或高",
        path: ["size"],
      });
    }
  });

export const TextWatermarkParams = z.object({
  type: z.literal("text"),
  ...watermarkCommon,
  /** 文字内容：1–64 字符，trim 后非空，不含控制字符（单行）；也不含 `'`——ffmpeg 滤镜选项分词器
   *  无法把字面单引号送进 drawtext（spec.md §10.1 / ADR-0018 转义约束） */
  text: z
    .string()
    .transform((s) => s.trim())
    .refine((s) => s.length >= 1 && s.length <= WATERMARK_TEXT_MAX, {
      message: `文字内容须为 1–${WATERMARK_TEXT_MAX} 个字符`,
    })
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s), { message: "文字内容不能包含控制字符" })
    .refine((s) => !s.includes("'"), { message: "文字内容不能包含单引号 '（ffmpeg drawtext 无法渲染该字符）" }),
  /** 字体（Worker 内置 Noto CJK 清单，@openvod/shared WATERMARK_FONTS） */
  font: z.enum(WATERMARK_FONTS),
  /** 文字颜色 #RRGGBB */
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "颜色须为 #RRGGBB"),
  /** 阴影：null = 无阴影（默认） */
  shadow: WatermarkShadow.nullable().default(null),
  size: WatermarkTextSize,
});

export const WatermarkParams = z.discriminatedUnion("type", [
  ImageWatermarkParams,
  TextWatermarkParams,
]);

export type WatermarkParamsValue = z.infer<typeof WatermarkParams>;

/** 水印模板 DTO（API 输出形状；image_* 列仅图片型有值，文字型恒 null） */
export const WatermarkTemplateDTO = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  type: z.enum(["image", "text"]),
  params: WatermarkParams,
  image_ext: z.string().nullable(),
  image_key: z.string().nullable(),
  image_bytes: z.number().int().nullable(),
  image_width: z.number().int().nullable(),
  image_height: z.number().int().nullable(),
  /** 图片可用性：text 恒 ready；image 型 missing = 尚未上传图片（不可被转码模板关联） */
  image_status: z.enum(["ready", "missing"]),
  /** 引用它的转码模板数（spec.md §10.3 一次 groupBy；>0 时删除返回 409） */
  referenced_by: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** 模板字段基础对象（无默认值；create 附加默认值，update 取 partial） */
const WatermarkTemplateInput = z.object({
  name: z.string().trim().min(1, "模板名不能为空").max(WATERMARK_NAME_MAX),
  description: z.string().max(WATERMARK_DESCRIPTION_MAX).optional(),
  params: WatermarkParams,
});

/** 新建水印模板：type 由 params.type 判别（图片 / 文字专属参数互不可混） */
export const CreateWatermarkRequest = WatermarkTemplateInput;

/** PATCH 语义：字段缺省 = 不修改；params.type 必须与既有模板一致（服务端校验） */
export const UpdateWatermarkRequest = WatermarkTemplateInput.partial();

// ---- 转码任务（M2，ADR-0008/0014；仅管理端与 Worker 消费，Go 分发端不消费 → 不进 gen-json 清单） ----

/** transcode_jobs.status 取值（与 Prisma `JobStatus` 枚举逐字一致）。
 *  阶段顺序：排队中 → 探测中 → **拉取源片** → 转码中 → 封装上传中 → 完成（DOWNLOADING 为 2026-10-17 新增，
 *  源片拉取到本地与转码是两个阶段：转码输入本地文件，多档只下载一次，状态可区分）。
 *  CANCELLED 为 2026-11-12 新增（终结态）：管理端取消后由 Worker 中断执行并落库（spec.md §5.1）。 */
export const JOB_STATUSES = [
  "QUEUED",
  "PROBING",
  "DOWNLOADING",
  "ENCODING",
  "PACKAGING",
  "DONE",
  "FAILED",
  "CANCELLED",
] as const;

/** 未终结状态（认领候选 / 「进行中任务」统计 / 产物删除守卫共用；各消费方统一引用此常量） */
export const ACTIVE_JOB_STATUSES = ["QUEUED", "PROBING", "DOWNLOADING", "ENCODING", "PACKAGING"] as const;

/**
 * 任务快照中的水印段（spec.md §10.4 / ADR-0018）：**自包含**——submit 时把水印模板内容
 * （含图片元数据）固化进 transcode_jobs.template_snapshot.watermark，模板 / 图片后续变更
 * 不影响已入队任务；Worker 只读快照，不回查 watermark_templates。
 */
export const WatermarkSnapshot = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(["image", "text"]),
  params: WatermarkParams,
  /** 图片型专属（文字型为 null）：Worker 据此预签名取图并作为 ffmpeg 第二输入 */
  image_key: z.string().nullable().optional(),
  image_ext: z.string().nullable().optional(),
  image_width: z.number().int().nullable().optional(),
  image_height: z.number().int().nullable().optional(),
});

export type WatermarkSnapshotValue = z.infer<typeof WatermarkSnapshot>;

/** 发起任务时写入 `transcode_jobs.template_snapshot` 的模板快照（防漂移：模板后续改删不影响已入队任务） */
export const TranscodeTemplateSnapshot = z
  .object({
    template_id: z.string(),
    name: z.string(),
    /** 模板适用媒资类型（ADR-0023）：Worker 据此选视频 / 音频编译链 */
    kind: z.enum(TEMPLATE_KINDS),
    keep_original: z.boolean(),
    encrypt: z.boolean(),
    format: z.enum(TEMPLATE_FORMATS),
    params: z.union([TranscodeTemplateParams, AudioTemplateParams]).nullable(),
    /** 关联水印快照（null / 缺省 = 不烧录水印） */
    watermark: WatermarkSnapshot.nullable().optional(),
  })
  .superRefine((v, ctx) => {
    // 「模板保存 + 任务发起」两层校验的 Worker 侧兜底：脏快照直接判不可执行，而不是产出错片
    if (v.keep_original && v.watermark != null) {
      ctx.addIssue({
        code: "custom",
        message: "keep_original 模板不能携带水印快照（不重编码无法烧录水印）",
        path: ["watermark"],
      });
    }
    if (v.watermark?.type === "image" && !v.watermark.image_key) {
      ctx.addIssue({
        code: "custom",
        message: "图片水印快照缺少 image_key（提交时水印图尚未上传）",
        path: ["watermark", "image_key"],
      });
    }
  });

/** submit 单次最多可选的模板数（每个模板各入队一条任务；products 各落 proceed/{mediaId}/{templateId}/） */
export const TRANSCODE_SUBMIT_MAX_TEMPLATES = 10;

/** 发起转码：**多选**模板（template_ids）。每个模板独立快照、各自入队一条 transcode_jobs（ADR-0014）。 */
export const TranscodeSubmitRequest = z.object({
  template_ids: z
    .array(z.string().min(1))
    .min(1, "请至少选择一个转码模板")
    .max(TRANSCODE_SUBMIT_MAX_TEMPLATES, `单次最多选择 ${TRANSCODE_SUBMIT_MAX_TEMPLATES} 个模板`),
});

/** 单条已入队任务（一个模板一条；便于 UI 逐个反馈） */
export const TranscodeSubmitJob = z.object({
  job_id: z.string(),
  template_id: z.string(),
  template_name: z.string(),
  /** 该任务快照里固化的水印（null = 不烧录水印；spec.md §10.4） */
  watermark_id: z.string().nullable(),
  status: z.enum(JOB_STATUSES),
});

export const TranscodeSubmitResponse = z.object({
  /** 已入队任务（顺序与请求 template_ids 去重后一致） */
  jobs: z.array(TranscodeSubmitJob),
});

/** 转码任务列表项（管理端「转码任务」页） */
export const TranscodeJobDTO = z.object({
  id: z.string(),
  media_id: z.string(),
  media_title: z.string().nullable(),
  status: z.enum(JOB_STATUSES),
  template_id: z.string().nullable(),
  /** 取快照里的模板名（模板被删也能追溯） */
  template_name: z.string().nullable(),
  attempts: z.number().int(),
  /** 当前阶段进度（0–100；DOWNLOADING / ENCODING 阶段有意义，其余为 null） */
  progress: z.number().int().min(0).max(100).nullable(),
  /** 分发端是否持有有效租约（执行中）；未认领 / worker 失联（租约过期）时为 false —— 「取消」操作的依据 */
  lease_active: z.boolean(),
  /** 取消请求提交时间（null = 未请求取消）；执行中的任务由 Worker 轮询到后立即中断并置 CANCELLED */
  cancel_requested_at: z.string().nullable(),
  last_error: z.string().nullable(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  /** 各阶段起点（2026-12-19 任务时间线）：null = 尚未进入该阶段 / 旧任务无记录 */
  probing_at: z.string().nullable(),
  downloading_at: z.string().nullable(),
  encoding_at: z.string().nullable(),
  packaging_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

/**
 * 任务日志尾部（管理端「日志」抽屉；ADR-0017 修订 / ADR-0031）。
 * Worker / 管理端本机执行器每 2s 有变化才覆盖写 `logs/{jobId}.json` 并递增 seq；
 * 客户端带 after=<上次 seq>，未变化时 tail 为 null（不回传 48KB 文本）。
 */
export const TranscodeJobLogsResponse = z.object({
  seq: z.number().int(),
  /** null = 自 after 起无更新，客户端保持现有内容 */
  tail: z.string().nullable(),
});

/** 批量删除任务上限（与列表一次返回的条数一致：一次最多清理当前可见范围） */
export const TRANSCODE_JOBS_DELETE_MAX = 200;

/**
 * 批量删除转码任务（2026-11-14）：只删 `transcode_jobs` 行，不动对象存储里的产物与 `hls_keys`。
 * 仅**非进行中**（DONE / FAILED / CANCELLED）可删；进行中的任务在响应 `skipped` 里回报，不整体失败。
 */
export const TranscodeJobsDeleteRequest = z.object({
  ids: z
    .array(z.string().min(1))
    .min(1, "请至少选择一个任务")
    .max(TRANSCODE_JOBS_DELETE_MAX, `单次最多删除 ${TRANSCODE_JOBS_DELETE_MAX} 个任务`),
});

export const TranscodeJobsDeleteResponse = z.object({
  /** 实际删除的任务数 */
  deleted: z.number().int(),
  /** 未删除的任务及原因（进行中 / 不存在） */
  skipped: z.array(z.object({ id: z.string(), reason: z.string() })),
});

/**
 * Worker 唤醒请求（admin → worker，http / invoked 共用）。
 * `job_ids` 只被 invoked 模式消费（定向认领，不扫队列）；http 模式忽略载荷、照常 drain 队列。
 * admin 在多任务时**逐任务各发一次**（一次唤醒 = 一次异步实例，避免同实例串行被巡检误判）。
 */
export const WorkerWakeRequest = z.object({
  job_ids: z.array(z.string().min(1)).max(TRANSCODE_SUBMIT_MAX_TEMPLATES).optional(),
});

/**
 * CEK 轮换计划密钥（spec.md §4.4，2026-11-13）：发起轮换时由管理端生成**一次**，
 * 固化进该批**全部**轮换任务的 `transcode_jobs.key_plan`。
 * 所有任务（含重启 / 乱序执行）都用同一把新 CEK 产出与落库 → 幂等、失败可安全重启。
 * 仅含 MK 封装形态（wrapped_cek），明文 CEK 绝不落库（spec.md §4.1）；
 * 该快照只进任务行，绝不进任何管理端响应 DTO。
 */
export const MediaKeyPlanSnapshot = z.object({
  kid: z.string(),
  method: z.string(),
  /** 显式 IV（纯 hex，无 0x） */
  iv: z.string(),
  /** MK(AES-256-GCM) 封装的 CEK（hex） */
  wrapped_cek: z.string(),
  mk_ver: z.number().int(),
});

/** CEK 轮换：单条已入队的重转码任务（一个加密模板一条） */
export const RotateCekJob = z.object({
  job_id: z.string(),
  template_id: z.string(),
  template_name: z.string(),
  status: z.enum(JOB_STATUSES),
});

/** CEK 轮换：未入队的产物说明（模板缺失 / 未加密 / 旧布局等，供 UI 明示） */
export const RotateCekSkipped = z.object({
  template_id: z.string().nullable(),
  template_name: z.string().nullable(),
  /** 跳过原因（面向管理员） */
  reason: z.string(),
});

// ---- 密钥管理（spec.md §4.3；ADR-0006） ----
// 仅管理端消费：分发端 /key 返回裸字节（octet-stream）、Go 侧不消费任何 DTO，
// 故本节**不进 gen-json.ts 清单、不生成 Go struct**（同转码模板，ADR-0014）。
// P0 红线：本节所有 schema 都不含「明文 CEK / 封装 CEK」字段，从类型层杜绝密钥外泄。

/** 密钥列表项（含媒资展示信息；绝不含任何密钥材料） */
export const MediaKeyListItem = z.object({
  media_id: z.string(),
  title: z.string().nullable(),
  media_status: z.string().nullable(),
  kid: z.string(),
  method: z.string(),
  mk_ver: z.number().int(),
  created_at: z.string(),
  /** 该媒资 proceed 分区对象数（存储不可用时为 null，便于判断密钥是否真在被使用） */
  proceed_objects: z.number().int().nullable(),
});

/** 密钥详情（iv 是公开值：本就写在清单 EXT-X-KEY 中） */
export const MediaKeyDetail = MediaKeyListItem.extend({
  iv: z.string(),
  /** 未吊销且未过期的播放会话数（>0 = 密钥正在被使用，删除会被拒） */
  active_sessions: z.number().int(),
});

/** MK 版本状态：只暴露版本号与用量计数，不暴露任何密钥材料 */
export const MasterKeyStatus = z.object({
  active_ver: z.number().int(),
  versions: z.array(z.object({ ver: z.number().int(), keys: z.number().int() })),
  total_keys: z.number().int(),
});

export const RotateMasterKeysRequest = z.object({
  /** 只轮换来自该版本的行（省略 = 全部非 active 版本） */
  from_ver: z.number().int().positive().optional(),
});

export const RotateMasterKeysResponse = z.object({
  rotated: z.number().int(),
  failed: z.number().int(),
  to_ver: z.number().int(),
  /** 失败明细（仅 kid / media_id 与原因，不含密钥材料；最多返回 20 条） */
  errors: z.array(z.object({ media_id: z.string(), kid: z.string(), message: z.string() })).max(20),
});

/** CEK 轮换请求（spec.md §4.4）：无参数，路径即定位媒资 */
export const RotateCekRequest = z.object({});

export const RotateCekResponse = z.object({
  media_id: z.string(),
  /** 新密钥 kid（仅标识符，供确认反馈；不含任何密钥材料） */
  kid: z.string(),
  /** 已入队的重转码任务（每个有产物的加密模板一条，共用 key_plan 里同一把新 CEK） */
  jobs: z.array(RotateCekJob),
  /** 有产物但未入队的模板（模板已删 / 未加密 / 旧布局），UI 明示 */
  skipped: z.array(RotateCekSkipped),
});

// ---- 播放端用户管理（ADR-0004 users 表 / ADR-0007 账户域） ----
// 仅管理端消费（分发端用户读模型在 Go 侧独立对齐）：分发端 login 只按 username 查 users 表，
// 不消费本组 DTO，故本节**不进 gen-json.ts 清单、不生成 Go struct**（同转码模板 / 密钥管理）。

/** users.status 取值（与 Prisma `UserStatus` 枚举逐字一致） */
export const USER_STATUSES = ["ACTIVE", "DISABLED"] as const;

/** 播放端用户名：字母数字与 `.` `_` `-`，3–32 位 */
export const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,32}$/;

/** 口令长度上限：bcrypt 只取前 72 字节，超出被静默丢弃（多字节字符截断还可能与校验端不一致），契约层直接拒绝 */
export const USER_PASSWORD_MAX_LENGTH = 72;

/** 并发播放会话上限上限值（ADR-0007：0 = 不限） */
export const MAX_CONCURRENT_SESSIONS_MAX = 10_000;

// ---- 用户级分发策略（ADR-0022，2026-11-26）----

/** 允许播放范围：全部 / 指定分类（含子孙）/ 指定媒资 / 一条都不给 */
export const DISTRIBUTION_LIST_MODES = ["all", "categories", "media", "none"] as const;

/** 并发模式：limit = 取 max_concurrent_sessions；unlimited = 不限 */
export const CONCURRENCY_MODES = ["limit", "unlimited"] as const;

/** category_ids 仅 mode=categories 生效，media_ids 仅 mode=media 生效（对应模式至少选一个） */
export const DistributionListScope = z
  .object({
    mode: z.enum(DISTRIBUTION_LIST_MODES).default("all"),
    category_ids: z.array(z.string()).default([]),
    media_ids: z.array(z.string()).default([]),
  })
  .refine((v) => v.mode !== "categories" || v.category_ids.length > 0, {
    message: "选择「指定分类」时至少需要一个分类",
    path: ["category_ids"],
  })
  .refine((v) => v.mode !== "media" || v.media_ids.length > 0, {
    message: "选择「指定媒资」时至少需要一个媒资",
    path: ["media_ids"],
  });

/**
 * 用户级分发策略（分发端强制，ADR-0022；ADR-0025 增 media_types）：
 *   - list_scope：允许播放范围；category_ids 含子孙分类；media_ids 精确指定媒资；
 *   - allow_list：是否允许获取列表；关闭后仍可按 ID 播放，但列表为空；
 *   - template_ids：null / [] = 不限制；非空 = 允许播放的转码模板白名单；
 *   - subtitles：字幕可访问性（两态）；
 *   - lyrics：TTML 歌词可访问性（两态，ADR-0024）；
 *   - media_types：允许播放的媒资类型（默认两类都允许；空数组 = 一条都不给）；
 *   - allow_original：是否允许获取未转码原文件（ADR-0026；缺省 false = 不开放）。
 * 分发端对 NULL / 脏值按降级处理，绝不让播放因策略解析失败中断。
 */
export const DistributionPolicy = z.object({
  list_scope: DistributionListScope.default({ mode: "all", category_ids: [], media_ids: [] }),
  allow_list: z.boolean().default(true),
  template_ids: z.array(z.string()).nullable().default(null),
  subtitles: z.boolean().default(true),
  lyrics: z.boolean().default(true),
  media_types: z.array(z.enum(MEDIA_TYPES)).min(1).default(["VIDEO", "AUDIO"]),
  /** 允许访问未转码原文件（原视频 / 原音频作为独立产物，仍走签名 URL；缺省 false） */
  allow_original: z.boolean().default(false),
});

/** 用户 DTO（绝不包含 password_hash：管理端无查看口令哈希的入口） */
export const UserDTO = z.object({
  id: z.string(),
  username: z.string(),
  display_name: z.string().nullable(),
  status: z.enum(USER_STATUSES),
  /** 单用户并发播放会话上限，0 = 不限（ADR-0007） */
  max_concurrent_sessions: z
    .number()
    .int()
    .min(0)
    .max(MAX_CONCURRENT_SESSIONS_MAX),
  /** 并发模式：unlimited 时忽略上限列（ADR-0022） */
  concurrency_mode: z.enum(CONCURRENCY_MODES),
  /** 用户级分发策略；null = 全部最宽松（改造前行为） */
  distribution_policy: DistributionPolicy.nullable(),
  /** 未过期且未吊销的播放会话数（封禁 / 删除前的判断依据） */
  active_sessions: z.number().int(),
  /** 分发端 login 成功时刷新（ADR-0007） */
  last_login_at: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** 口令字段（创建 / 重置密码共用）：≥8 位，≤72 字节） */
const UserPassword = z
  .string()
  .min(8, "密码至少 8 位")
  .max(USER_PASSWORD_MAX_LENGTH, `密码最多 ${USER_PASSWORD_MAX_LENGTH} 个字符`);

const UserMaxConcurrentSessions = z
  .number()
  .int()
  .min(0, "并发上限不能为负")
  .max(MAX_CONCURRENT_SESSIONS_MAX, `并发上限最大 ${MAX_CONCURRENT_SESSIONS_MAX}`);

/** 创建播放端用户（bcrypt 哈希后入库，ADR-0007） */
export const CreateUserRequest = z.object({
  username: z
    .string()
    .trim()
    .regex(USERNAME_PATTERN, "用户名需为 3–32 位字母、数字、`.`、`_` 或 `-`"),
  password: UserPassword,
  /** 可选：缺省 / null / 空串 = 默认沿用用户名（业务侧归一，见 apps/admin/src/lib/users.ts） */
  display_name: z.string().trim().max(64).nullish(),
  max_concurrent_sessions: UserMaxConcurrentSessions.default(0),
  /** 并发模式，缺省 limit（沿用上限列，ADR-0022） */
  concurrency_mode: z.enum(CONCURRENCY_MODES).default("limit"),
  /** 分发策略：缺省 null = 全部最宽松；新建即可配（§6 H） */
  distribution_policy: DistributionPolicy.nullish(),
  status: z.enum(USER_STATUSES).default("ACTIVE"),
});

/** PATCH 语义：字段缺省 = 不修改；display_name 传 null / 空串 = 回退沿用用户名（与创建一致） */
export const UpdateUserRequest = z
  .object({
    display_name: z.string().trim().max(64).nullable().optional(),
    status: z.enum(USER_STATUSES).optional(),
    max_concurrent_sessions: UserMaxConcurrentSessions.optional(),
    concurrency_mode: z.enum(CONCURRENCY_MODES).optional(),
    /** 传 null = 恢复默认（全部最宽松）；缺省 = 不修改 */
    distribution_policy: DistributionPolicy.nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "没有需要更新的字段" });

/** 重置密码（管理员代重置，业务侧口令由 App 用户自行保管） */
export const ResetUserPasswordRequest = z.object({
  password: UserPassword,
});

export const UserListResponse = z.object({
  total: z.number().int(),
  items: z.array(UserDTO),
});

/**
 * 分发策略表单的只读选项（ADR-0022 §7）：
 * 分类树扁平输出（parent_id 组树，含系统默认分类）+ 转码模板清单（id / name）。
 */
export const DistributionOptionsResponse = z.object({
  categories: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      parent_id: z.string().nullable(),
      /** 分类归属类型（ADR-0025）：表单按当前媒资类型过滤 */
      kind: z.enum(["VIDEO", "AUDIO"]),
      is_system: z.boolean(),
    }),
  ),
  templates: z.array(z.object({ id: z.string(), name: z.string(), kind: z.enum(TEMPLATE_KINDS) })),
});

// ---- 字幕轨道管理（spec.md §7；ADR-0009）----
// 管理端消费整组（轨道 CRUD）；分发端只消费 PlaybackSubtitleDTO（随 play 下发）。
// 本组 DTO 仅管理端使用，**不进 gen-json.ts 清单、不生成 Go struct**（同模板 / 密钥 / 用户组）。

/** media_subtitles.status 取值（与 Prisma `SubtitleStatus` 枚举逐字一致；v1 上传同步校验，恒为 READY） */
export const SUBTITLE_STATUSES = ["PROCESSING", "READY", "FAILED"] as const;

/** 字幕上传可接受的文件格式（ADR-0024：上传时归一化为 WebVTT） */
export const SUBTITLE_FORMATS = ["VTT", "SRT", "LRC"] as const;

/** 字幕轨道 DTO（管理端「字幕管理」抽屉；spec.md §7.4） */
export const SubtitleTrackDTO = z.object({
  /** trackId：同时是 media_subtitles.id、存储文件名与 API 路径参数（spec.md §7.1） */
  id: z.string(),
  /** BCP-47 语言标签（服务端归一化后的连字符形态，如 `zh-CN`） */
  lang: z.string(),
  /** 上传来源格式（ADR-0024） */
  source_format: z.enum(SUBTITLE_FORMATS),
  label: z.string(),
  is_default: z.boolean(),
  status: z.enum(SUBTITLE_STATUSES),
  bytes: z.number().int(),
  /** 内容版本号（ADR-0009 2026-11-13 修订）：覆盖文本 +1；字幕签名 URL 携带 ?v= 该值 */
  content_version: z.number().int(),
  /** 相对存储键 proceed/{mediaId}/subtitles/{trackId}.vtt */
  storage_key: z.string(),
  /** 对应对象是否存在（存储不可用时为 null） */
  storage_ok: z.boolean().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** PATCH 轨道元信息：字段缺省 = 不修改（语言走同一归一化与唯一校验） */
export const UpdateSubtitleTrackRequest = z
  .object({
    label: z.string().trim().min(1, "展示名不能为空").max(SUBTITLE_LABEL_MAX).optional(),
    lang: z.string().trim().min(2).max(35).optional(),
    is_default: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "没有需要更新的字段" });

// ---- TTML 歌词轨管理（spec.md §7；ADR-0024）----
// 仅管理端消费；分发端只消费 PlaybackLyricsDTO（随 play 下发）。不进 gen-json.ts 清单。

/** 歌词轨 DTO（管理端「歌词管理」抽屉）：多轨按独立 id 区分，不按语言 */
export const LyricsTrackDTO = z.object({
  id: z.string(),
  label: z.string(),
  is_default: z.boolean(),
  status: z.enum(SUBTITLE_STATUSES),
  bytes: z.number().int(),
  content_version: z.number().int(),
  /** 相对存储键 proceed/{mediaId}/lyrics/{id}.ttml */
  storage_key: z.string(),
  storage_ok: z.boolean().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

/** PATCH 歌词轨元信息：字段缺省 = 不修改 */
export const UpdateLyricsTrackRequest = z
  .object({
    label: z.string().trim().min(1, "展示名不能为空").max(LYRICS_LABEL_MAX).optional(),
    is_default: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "没有需要更新的字段" });

// ---- 媒资分类与自定义元数据（spec.md §8；ADR-0016）----
// 仅管理端消费：分发端不消费分类 DTO（自定义元数据经 `media.custom_data` 的**公开白名单**
// 输出，Go 侧手工对齐，见 spec.md §8.4）→ 本节**不进 gen-json.ts 清单、不生成 Go struct**
// （同转码模板 / 密钥 / 用户组）。

/** 分类节点 DTO（管理端「分类管理」页；层级由 `parent_id` 表达，客户端组树，spec.md §8.1） */
export const MediaCategoryDTO = z.object({
  id: z.string(),
  /** 归属类型（ADR-0025）：视频 / 音频各一棵树 */
  kind: z.enum(MEDIA_TYPES),
  name: z.string(),
  description: z.string().nullable(),
  /** 上级分类 ID；null = 顶级 */
  parent_id: z.string().nullable(),
  sort_order: z.number().int(),
  /** 系统内置分类（默认分类「其他」）：**不可删除**；未设置分类的媒资默认归入它（spec.md §8.1） */
  is_system: z.boolean(),
  /** 直属该分类的媒资数（不含子孙） */
  media_count: z.number().int(),
  /** 含子孙分类的媒资数（**保留字段**：当前管理端不展示，仅 API 返回） */
  descendant_media_count: z.number().int(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const MediaCategoryListResponse = z.object({
  total: z.number().int(),
  items: z.array(MediaCategoryDTO),
});

/** 分类字段基对象（无默认值；create 附加默认值，update 取 partial —— zod v4 禁止对带 refine 的 schema 调 .partial()） */
const MediaCategoryInput = z.object({
  kind: z.enum(MEDIA_TYPES),
  name: z
    .string()
    .trim()
    .min(1, "分类名不能为空")
    .max(MEDIA_CATEGORY_NAME_MAX, `分类名最多 ${MEDIA_CATEGORY_NAME_MAX} 个字符`),
  /** 分类自身的描述（管理端「分类管理」页；**与媒资的视频描述 `media.description` 无关**） */
  description: z
    .string()
    .trim()
    .max(MEDIA_CATEGORY_DESCRIPTION_MAX, `分类描述最多 ${MEDIA_CATEGORY_DESCRIPTION_MAX} 个字符`)
    .nullable()
    .optional(),
  /** 上级分类 ID；null / 缺省 = 顶级（移动时服务端校验环路，spec.md §8.1） */
  parent_id: z.string().nullable().optional(),
  sort_order: z.number().int().min(0).max(MEDIA_CATEGORY_SORT_MAX).optional(),
});

export const CreateMediaCategoryRequest = MediaCategoryInput.extend({
  kind: z.enum(MEDIA_TYPES).default("VIDEO"),
  sort_order: z.number().int().min(0).max(MEDIA_CATEGORY_SORT_MAX).default(0),
});

/** PATCH 语义：字段缺省 = 不修改；`description: null` = 清空描述；`parent_id: null` = 移到顶级 */
export const UpdateMediaCategoryRequest = MediaCategoryInput.partial().refine(
  (v) => Object.keys(v).length > 0,
  { message: "没有需要更新的字段" },
);

/** 标签数组（空白与去重由服务端 `normalizeMediaTags` 归一化；null / 空数组 = 清空） */
export const MediaTagsRequest = z
  .array(
    z
      .string()
      .trim()
      .min(1, "标签不能为空")
      .max(MEDIA_TAG_LENGTH_MAX, `单个标签最多 ${MEDIA_TAG_LENGTH_MAX} 个字符`),
  )
  .max(MEDIA_TAGS_MAX, `最多 ${MEDIA_TAGS_MAX} 个标签`);

/** 独立自定义元数据（key → value）：与分类 / 描述 / 标签分开，音视频通用 */
export const MediaCustomMetadataMap = z
  .record(
    z.string(),
    z.string().max(
      MEDIA_CUSTOM_METADATA_VALUE_MAX,
      `单个值最多 ${MEDIA_CUSTOM_METADATA_VALUE_MAX} 个字符`,
    ),
  )
  .superRefine((map, ctx) => {
    const entries = Object.entries(map);
    if (entries.length > MEDIA_CUSTOM_METADATA_MAX_ENTRIES) {
      ctx.addIssue({
        code: "custom",
        message: `自定义元数据最多 ${MEDIA_CUSTOM_METADATA_MAX_ENTRIES} 项`,
      });
      return;
    }
    const seen = new Set<string>();
    for (const [rawKey] of entries) {
      const key = rawKey.trim();
      if (!key) {
        ctx.addIssue({ code: "custom", message: "自定义元数据的键不能为空", path: [rawKey] });
        continue;
      }
      if (key.length > MEDIA_CUSTOM_METADATA_KEY_MAX) {
        ctx.addIssue({
          code: "custom",
          message: `单个键最多 ${MEDIA_CUSTOM_METADATA_KEY_MAX} 个字符`,
          path: [rawKey],
        });
      }
      if (seen.has(key)) {
        ctx.addIssue({ code: "custom", message: `自定义元数据的键重复：${key}`, path: [rawKey] });
      }
      seen.add(key);
    }
  });

/**
 * PATCH /api/admin/media/{id}：媒资字段部分更新（spec.md §8.2）。
 * `title` 走重命名语义（只改展示名）；`description` / `tags` / `category_id` 是分类、描述与标签；
 * `custom_metadata` 是独立的 key-value 自定义元数据（整体替换，null / 空对象 = 清空）；
 * `uploaded_at` 为自定义上传时间：**不进入**元数据投影与分发端下发，仅管理端展示 + 分发端列表排序回退（spec.md §3.1）。
 */
export const UpdateMediaRequest = z
  .object({
    title: z.string().trim().min(1, "展示名不能为空").max(191, "展示名过长（≤191 字符）").optional(),
    description: z
      .string()
      .trim()
      .max(MEDIA_DESCRIPTION_MAX, `描述最多 ${MEDIA_DESCRIPTION_MAX} 个字符`)
      .nullable()
      .optional(),
    tags: MediaTagsRequest.nullable().optional(),
    /** 归属分类 ID；null = 移出分类（分类必须存在，服务端校验） */
    category_id: z.string().nullable().optional(),
    /** 独立自定义元数据（key → value）；整体替换，null / {} = 清空 */
    custom_metadata: MediaCustomMetadataMap.nullable().optional(),
    /** 自定义上传时间（ISO 8601，UTC `Z` 或带时区偏移）；null = 恢复默认（回退存储对象原始写入时间） */
    uploaded_at: z
      .iso.datetime({ offset: true, error: "上传时间必须是合法的 ISO 8601 时间" })
      .nullable()
      .optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "没有需要更新的字段" });

// ---- 媒资批量操作（管理端专用）：逐条处理并在 failed 里回报失败项 -- 不进 gen-json 清单 ----

/** 单次批量操作的媒资数量上限（与转码任务批量删除同口径） */
export const MEDIA_BATCH_MAX = 200;

const MediaBatchIds = z
  .array(z.string().min(1))
  .min(1, "请至少选择一个媒资")
  .max(MEDIA_BATCH_MAX, `一次最多操作 ${MEDIA_BATCH_MAX} 个媒资`);

const MediaBatchFailedItem = z.object({
  id: z.string(),
  message: z.string(),
});

export const BatchDeleteMediaRequest = z.object({
  ids: MediaBatchIds,
});

export const BatchDeleteMediaResponse = z.object({
  deleted: z.array(z.string()),
  failed: z.array(MediaBatchFailedItem),
});

export const BatchUpdateMediaCategoryRequest = z.object({
  field: z.literal("category"),
  ids: MediaBatchIds,
  /** null = 迁回该媒资类型的系统默认分类「其他」 */
  category_id: z.string().nullable(),
});

export const BatchUpdateMediaCustomMetadataRequest = z.object({
  field: z.literal("custom_metadata"),
  ids: MediaBatchIds,
  custom_metadata: MediaCustomMetadataMap,
  /** false（默认）= 合并写入（同名键覆盖，其余保留）；true = 整体替换 */
  overwrite: z.boolean().default(false),
});

/** PATCH /api/admin/media/batch 请求体：按 field 区分批量改分类 / 批量改自定义元数据 */
export const BatchUpdateMediaRequest = z.discriminatedUnion("field", [
  BatchUpdateMediaCategoryRequest,
  BatchUpdateMediaCustomMetadataRequest,
]);

export const BatchUpdateMediaCategoryResponse = z.object({
  updated: z.array(z.string()),
  failed: z.array(MediaBatchFailedItem),
});

export const BatchUpdateMediaCustomMetadataResponse = BatchUpdateMediaCategoryResponse;

/**
 * 自定义元数据（管理端读取形态：三项**恒在**，空值分别为 null / null / []，便于表单回填）；
 * 下发形态（`custom_data` / 分发端 `custom`）为**稀疏投影**：空项不出现在 JSON 里（spec.md §8.3）。
 */
export const MediaCustomMetadataDTO = z.object({
  category: z.object({ id: z.string(), name: z.string(), path: z.string() }).nullable(),
  description: z.string().nullable(),
  tags: z.array(z.string()),
});

// ---- 媒资级转码产物展示与默认（spec.md §6.3/§11.1，2026-11-15）----
// 仅管理端消费：分发端直接读 media.product_settings 的 JSON（Go 侧手工解析），
// 故本节**不进 gen-json.ts 清单、不生成 Go struct**（同模板 / 密钥 / 用户组）。

/** 展示白名单上限（一次最多勾选的产物数；媒资产物规模远小于此） */
export const MEDIA_PRODUCT_VISIBLE_MAX = 100;

/** 媒资级产物设置（管理端详情返回；空值语义见字段注释） */
export const MediaProductSettingsDTO = z.object({
  /** 对播放端展示的模板 ID 白名单；null = 全部展示（新产物默认可见） */
  visible_template_ids: z.array(z.string()).nullable(),
  /** 进入后默认加载的模板产物；null = 未设置（回退全局默认模板 → 排序首项） */
  default_template_id: z.string().nullable(),
});

/** 模板 ID 形状与产物目录名一致（cuid），挡住手拼 / 脏值 */
const ProductTemplateId = z
  .string()
  .regex(TEMPLATE_ID_PATTERN, "模板 ID 形状不合法（应为 cuid）");

/**
 * PATCH /api/admin/media/{id}/product-settings：字段缺省 = 不修改。
 * `visible_template_ids: null` 或 `[]` = 全部展示；`default_template_id: null` = 取消媒资级默认。
 * 打开默认的产物必须处于展示范围（服务端在合并现有设置后再校验一次）。
 */
export const UpdateMediaProductSettingsRequest = z
  .object({
    visible_template_ids: z
      .array(ProductTemplateId)
      .max(MEDIA_PRODUCT_VISIBLE_MAX, `最多 ${MEDIA_PRODUCT_VISIBLE_MAX} 套产物`)
      .nullable()
      .optional(),
    default_template_id: ProductTemplateId.nullable().optional(),
  })
  .refine(
    (v) => v.visible_template_ids !== undefined || v.default_template_id !== undefined,
    { message: "没有需要更新的字段" },
  )
  .superRefine((v, ctx) => {
    if (
      v.default_template_id != null &&
      v.visible_template_ids != null &&
      !v.visible_template_ids.includes(v.default_template_id)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "默认产物必须在展示范围内",
        path: ["default_template_id"],
      });
    }
  });

// ---- 控制台总览（spec.md §2.1；仅管理端使用，不生成 Go struct） ----
const DashboardCount = z.number().int().nonnegative();

export const DashboardStatsResponse = z.object({
  media: z.object({
    total: DashboardCount,
    ready: DashboardCount,
    not_ingested: DashboardCount,
  }),
  jobs: z.object({
    active: DashboardCount,
    queued: DashboardCount,
    probing: DashboardCount,
    /** 拉取源片中的任务数（2026-10-17） */
    downloading: DashboardCount,
    encoding: DashboardCount,
    packaging: DashboardCount,
  }),
  users: z.object({
    total: DashboardCount,
    active: DashboardCount,
    disabled: DashboardCount,
  }),
  storage: z.object({
    /** 当前 root 下四个业务分区的对象大小总和，包含 HLS 分片 */
    used_bytes: DashboardCount,
  }),
  subtitles: z.object({
    total: DashboardCount,
    media_count: DashboardCount,
  }),
  products: z.object({
    /** 按媒资 × 模板计组数；旧布局按每媒资一组，字幕不计入 */
    total: DashboardCount,
    media_count: DashboardCount,
  }),
  metadata: z.object({
    total: DashboardCount,
    probe: DashboardCount,
    custom: DashboardCount,
    other: DashboardCount,
  }),
});

export type DashboardStats = z.infer<typeof DashboardStatsResponse>;

// ---- 状态探测（ADR-0031；仅管理端使用，不生成 Go struct） ----

export const StatusProbeServiceSchema = z.enum(["delivery", "worker"]);
export type StatusProbeService = z.infer<typeof StatusProbeServiceSchema>;

export const StatusProbeSampleSchema = z.object({
  at: z.number().int(),
  ok: z.boolean(),
  latency_ms: z.number().nonnegative().nullable(),
  /** 失败原因代码；正常为 null */
  error: z.string().nullable(),
});
export type StatusProbeSample = z.infer<typeof StatusProbeSampleSchema>;

export const StatusProbeStateSchema = z.enum(["ok", "down", "unknown", "unsupported"]);
export type StatusProbeState = z.infer<typeof StatusProbeStateSchema>;

export const StatusProbeLatestSchema = z.object({
  status: StatusProbeStateSchema,
  checked_at: z.number().int().nullable(),
  latency_ms: z.number().nonnegative().nullable(),
  error: z.string().nullable(),
});
export type StatusProbeLatest = z.infer<typeof StatusProbeLatestSchema>;

export const StatusProbeResponse = z.object({
  enabled: z.boolean(),
  interval_sec: z.number().int().positive(),
  delivery: StatusProbeLatestSchema,
  worker: StatusProbeLatestSchema.extend({
    supported: z.boolean(),
    last_seen_at: z.number().int().nullable(),
  }),
  history: z.object({
    delivery: z.array(StatusProbeSampleSchema),
    worker: z.array(StatusProbeSampleSchema),
  }),
});
export type StatusProbeResponse = z.infer<typeof StatusProbeResponse>;

/** 状态探测开关（状态页 / 设置接口共用） */
export const StatusProbeToggleRequest = z.object({
  enabled: z.boolean(),
});

// ---- 生命周期 Hook（ADR-0027；仅管理端使用，不生成 Go struct） ----

export const HookRunAsSchema = z.enum(HOOK_RUN_AS);
export const HookRuntimeSchema = z.enum(HOOK_RUNTIMES);
export const HookEventNameSchema = z.enum(HOOK_EVENT_NAMES);
export const HookDeliveryStatusSchema = z.enum(HOOK_DELIVERY_STATUSES);

/** 同一 Hook 的触发类型必须属于同一模块（转码事件在 worker、媒资事件在 admin 执行） */
function eventsShareModule(events: readonly string[]): boolean {
  const modules = new Set(events.map((event) => HOOK_EVENT_MODULE[event as keyof typeof HOOK_EVENT_MODULE]));
  return modules.size <= 1;
}

/** Hook 字段基对象（无默认值；create 附加默认值，update 取 partial —— 避免 PATCH 误重置未传字段） */
const HookInputBase = z.object({
  name: z.string().trim().min(1, "事件名不能为空").max(100, "事件名最多 100 个字符"),
  events: z
    .array(HookEventNameSchema)
    .min(1, "至少选择一个触发类型")
    .max(HOOK_EVENT_NAMES.length)
    .refine((events) => new Set(events).size === events.length, { message: "触发类型不能重复" }),
  script: z
    .string()
    .min(1, "脚本不能为空")
    .refine((value) => new TextEncoder().encode(value).length <= HOOK_LIMITS.scriptBytes, {
      message: `脚本不能超过 ${Math.floor(HOOK_LIMITS.scriptBytes / 1024)} KiB`,
    }),
  run_as: HookRunAsSchema,
  runtime: HookRuntimeSchema,
  timeout_ms: z
    .number()
    .int()
    .min(1_000, "超时不能小于 1 秒")
    .max(HOOK_LIMITS.maxTimeoutMs, `超时不能超过 ${HOOK_LIMITS.maxTimeoutMs / 1000} 秒`),
  sort_order: z.number().int().min(0).max(9_999),
  enabled: z.boolean(),
});

export const CreateHookRequest = HookInputBase.extend({
  run_as: HookRunAsSchema.default("CURRENT"),
  runtime: HookRuntimeSchema.default("BASH"),
  timeout_ms: HookInputBase.shape.timeout_ms.default(HOOK_LIMITS.timeoutMs),
  sort_order: HookInputBase.shape.sort_order.default(0),
  enabled: z.boolean().default(true),
}).refine((v) => eventsShareModule(v.events), {
  message: "一个事件只能绑定同一模块的触发类型（转码事件 / 媒资事件）",
  path: ["events"],
});

/** PATCH 语义：字段缺省 = 不修改 */
export const UpdateHookRequest = HookInputBase.partial()
  .refine((v) => Object.keys(v).length > 0, { message: "没有需要更新的字段" })
  .refine((v) => v.events === undefined || eventsShareModule(v.events), {
    message: "一个事件只能绑定同一模块的触发类型（转码事件 / 媒资事件）",
    path: ["events"],
  });

export const HookTestRequest = z.object({
  event: HookEventNameSchema,
});

export const HookDTO = z.object({
  id: z.string(),
  name: z.string(),
  script: z.string(),
  run_as: HookRunAsSchema,
  runtime: HookRuntimeSchema,
  timeout_ms: z.number().int(),
  sort_order: z.number().int(),
  enabled: z.boolean(),
  events: z.array(HookEventNameSchema),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const HookDeliverySummaryDTO = z.object({
  id: z.string(),
  hook_id: z.string().nullable(),
  hook_name: z.string(),
  event: z.string(),
  event_id: z.string(),
  dedupe_key: z.string().nullable(),
  status: HookDeliveryStatusSchema,
  run_as: HookRunAsSchema,
  runtime: HookRuntimeSchema,
  is_test: z.boolean(),
  exit_code: z.number().int().nullable(),
  error: z.string().nullable(),
  duration_ms: z.number().int().nullable(),
  attempt: z.number().int(),
  created_at: z.string(),
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
});

export const HookDeliveryDTO = HookDeliverySummaryDTO.extend({
  payload: z.unknown(),
  stdout: z.string().nullable(),
  stderr: z.string().nullable(),
});

export type HookDTOValue = z.infer<typeof HookDTO>;
export type HookDeliverySummary = z.infer<typeof HookDeliverySummaryDTO>;
export type HookDeliveryDetail = z.infer<typeof HookDeliveryDTO>;

// 管理端 / Worker 直接复用同一份 zod 实例做请求校验（避免各包重复声明 zod 依赖）
export { z } from "zod";
