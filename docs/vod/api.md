# OpenVOD HTTP API 参考

覆盖全部 HTTP 接口：**管理端（Control Plane，`apps/admin`，Next.js 全栈）** 与
**分发端（Data Plane，`apps/delivery`，Go 1.26 + Chi）**。

| 项 | 位置 |
|---|---|
| 契约真相源（DTO） | `packages/contracts/src/index.ts`（zod）→ JSON Schema → Go struct（`apps/delivery/internal/contracts/`，生成物入库，CI diff 门禁） |
| 跨端常量（错误码 / 存储键 / 上限） | `packages/shared/src/index.ts`（Go 侧手工对齐） |
| 功能规范 | [spec.md](./spec.md)：§2 管理端 / §5 转码 / §6 分发端 / §7 字幕 / §8 分类与自定义元数据 |
| 决策 | [decisions/](./decisions/)（ADR-0004 数据面、0006 加密播放、0007 鉴权、0010 分发端 API 面、0014 模板、0016 分类与自定义元数据） |
| 排错 | [dev-workflow.md](./dev-workflow.md)（§5 播放链路调试 / §8 排错速查） |

> 标记约定：🆕 = 2026-09-24 新增或变更（分类管理、媒资自定义元数据、分发端 `custom` 公开白名单）。
> 本文件按**实现**编写；与契约声明不一致处集中在 [§3.3 已知差异](#33-已知差异与未实现项)。

---

## 0. 通用约定

### 0.1 两个面、两套鉴权（勿混用）

| 面 | 基址 | 鉴权 | 载体 | 签发方 |
|---|---|---|---|---|
| 管理端 API | `http://<admin>/api/admin/*` | better-auth **DB 会话**（可吊销） | httpOnly Cookie | 管理端自身（登录页邮箱口令 / OIDC 双轨） |
| 管理端认证 API | `http://<admin>/api/auth/*` | — | — | better-auth 挂载点 |
| 分发端业务 API | `http://<delivery>/v1/auth/login`、`/v1/media*` | **ES256 JWT** | `Authorization: Bearer <token>` | 分发端（私钥存 `signing_keys`，MK 封装） |
| 分发端播放资源 | `/v1/media/{id}/manifest/*`、`/key`、`/subtitles/*.vtt` | **URL 签名 token**（HMAC-SHA256） | query `t`（Safari 原生 HLS 必须）或 header `X-Playback-Token` | 分发端（`play` 时一并下发） |

> Safari 原生 HLS 的分片与密钥请求无法自定义请求头，因此播放资源鉴权**必须**走 URL query 签名 token（ADR-0006）。

### 0.2 错误信封与错误码

所有 JSON 错误统一为：

```json
{ "error": { "code": "bad_request", "message": "字段路径: 具体原因" } }
```

`code` 取值（`packages/shared ERROR_CODES`，Go 侧 `internal/contracts/ErrorEnvelope.go` 对齐）：

`unauthorized` · `invalid_credentials` · `forbidden` · `bad_request` · `bad_token` · `not_found` ·
`not_playable` · `session_limit` · `template_not_allowed` · `subtitle_not_allowed` · `lyrics_not_allowed` ·
`rate_limited` · `not_implemented` · `internal`

约定：**409 冲突复用 `bad_request`**（管理端历史口径，消息说明原因）；分发端分别使用
`not_playable`（409，产物/状态不可播）、`session_limit`（409，并发上限），以及分发策略的三枚
403：`template_not_allowed`（该账号不允许这套转码产物）、`subtitle_not_allowed`（该账号无字幕权限）、
`lyrics_not_allowed`（该账号无歌词权限）。

### 0.3 其它通用纪律

- **缓存**：管理端 `apiJson` / `apiError` 一律附 `Cache-Control: no-store`；分发端 m3u8 / 密钥响应
  必须 `no-store`（P0 纪律，CI 门禁 `assert-unsigned-403` / `assert-no-store`）；字幕响应按 token 形态区分
  （ADR-0009 2026-11-13 修订）：共享 token（URL 带 `?v=`）→ `public, max-age=<N>`（默认 600s），会话 token
  → `no-store`；错误响应恒 `no-store`。JSON 响应（healthz / login / media / play）不设 `Cache-Control`。
- **请求体**：分发端 JSON body 上限 **64 KiB**；管理端设置写入上限 **64 KiB**；字幕文件 ≤ **5 MiB**。
- **时间**：ISO 8601 字符串（管理端 DTO 为 `toISOString()`；分发端 `expires_at` 为 RFC3339 UTC）。
- **CORS**：分发端由 `DELIVERY_CORS_ORIGINS`（默认 `*`，逗号分隔）控制；允许头
  `Content-Type, Authorization, X-Playback-Token, Range`，暴露头 `Content-Length, Content-Range, Accept-Ranges`；
  任意路径 `OPTIONS` → `204`。管理端 UI/API 同源，无 CORS。
- **分页**：分发端 `GET /v1/media` 的 `cursor` **未实现**（`next_cursor` 恒 `null`）；管理端列表接口不分页。

---

## 1. 管理端 API（Control Plane）

### 1.0 守卫与系统端点

| 端点 | 认证 | 说明 |
|---|---|---|
| `GET /healthz` | 无 | `200 {"ok":true,"db":<bool>}`（`db` 仅观测，不影响状态码） |
| `GET /api/setup` | 无 | 未初始化：`200 {setup_completed:false, database_initialized, master_keys_ok, master_keys_error, master_keys_hint, master_keys_versions, storage_configured}`；空库时 `database_initialized:false` 并附 `database_state`（`missing_tables` / `missing_database` / `unreachable`）与 `database_message`，已完成：`403 forbidden`「系统已完成初始化」 |
| `POST /api/setup/database` | 无 | 首次启动建表（ADR-0028）：SSE 流式返回 `data: {"type":"log","line"}`，结束 `data: {"type":"done","ok":true\|false,"state","message"}`。与进程启动时的自动初始化共用同一任务；MySQL 走 `migrate deploy`、SQLite 走 `db push`。已完成初始化 → `403 forbidden` |
| `POST /api/setup` | 无 | 首次启动向导：JSON body 必填 `s3_endpoint / s3_bucket / s3_access_key_id / s3_secret_access_key`，可选 `s3_region / s3_force_path_style / storage_root_prefix / storage_cdn_base_url / playback_base_url / admin_email / admin_password / admin_name`；返回 `200 {setup_completed:true, admin_error:null\|string, playback_account:null\|{username,password}, playback_error:null\|string}`（首次初始化自动生成 JWT 签名密钥，空库时创建默认播放账号 `preview` 并写入管理端预览配置；`playback_account` 只在本次响应返回一次）；已完成再调用 → `403 forbidden` |
| `/api/auth/*` | — | better-auth 挂载点（`GET`/`POST`）。登录页用 `POST /api/auth/sign-in/email`（审计 `console.login` / 失败 `console.login_failed`）；`sign-up` 被显式拒绝（`FORBIDDEN`「管理端不开放注册」）；OIDC 走 `POST /api/auth/sign-in/social` + `GET /api/auth/callback/generic-oidc`；登录设置页用 `GET /api/auth/list-accounts`（探测本地密码账号）与 `POST /api/auth/change-password`（body `{currentPassword, newPassword, revokeOtherSessions:true}`，管理员自助重置密码、吊销其他会话）；`sign-out` / `get-session` 为 better-auth 默认路径 |
| `/api/admin/*`（未实现路径） | 会话 | `501 {error:{code:"not_implemented", ...}}`（catch-all 占位） |

**`/api/admin/*` 守卫**（`apps/admin/src/lib/api.ts getAdminSession`）：无 Cookie 会话 **或** 首次启动向导未完成
（`system_settings.setup_completed` 非 `1`）→ `401 {"error":{"code":"unauthorized","message":"未登录"}}`。
业务错误经各自的 `*ErrorResponse` 映射为 `apiError(code, message, status)`，未识别异常 → `500 internal`。

**审计**：写操作落 `audit_logs`（`actorType:"admin_user"`，IP 取 `x-forwarded-for` 首段 / `x-real-ip`），
审计写失败不阻断业务。动作名清单见 [§3.2](#32-审计动作名)。

---

### 1.1 媒资

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/media` | — | `200 {total, items[]}`；条目 = `{id, title\|null, mediaType:"VIDEO"\|"AUDIO", status\|null, posterKey\|null, category\|null, description\|null, tags[], customMetadata, ext, key, size, lastModified?, uploadedAt\|null, assets{proceed,cover,metadata}, products[], subtitleCount, lyricsCount}`（ADR-0023/0024） | `500` |
| `POST /api/admin/media/upload/init?filename=<name>&title=<可选展示名>&hash=<可选64位SHA-256>` | — | 正常 `201 {duplicate:false, id, title, type, ext, key, uploadUrl, expiresAt}`；`uploadUrl` = `original/{id}.{ext}` 的预签名 **PUT**（TTL 6h，不经 CDN）；`type` 按扩展名推断（音频扩展名 → `AUDIO`，ADR-0023）；触发 `media.upload.started`。带 `hash` 且已有同内容媒资（原文件存在）→ `200 {duplicate:true, existing:{id,title,type}}`：不建占位行、不签发上传地址、不触发上传事件（ADR-0032） | `400` 缺 `filename` / 无法识别扩展名 / `hash` 不是 64 位十六进制；`500` 预签名或 DB 失败 |
| `POST /api/admin/media/upload/complete` | JSON `{id}` | 正常 `200 {duplicate:false, id, title, type, ext, key, size, metadata:{status:"pending"}}`；HEAD 确认对象后异步生成元数据（同旧上传端点，best-effort，可手动 `POST /{id}/metadata` 重跑）；触发 `media.upload.completed`。同内容已有更早媒资 → 删除本次对象与占位行，返回 `200 {duplicate:true, existing:{id,title,type}}`（ADR-0032） | `400` 缺 id / id 形状非法；`404` 占位行不存在；`409` 对象未写入（上传中断）；`500` |
| `POST /api/admin/media/upload/abort` | JSON `{id, reason?}` | `200 {aborted: boolean}`；删残留对象与占位行，幂等；`reason` 缺省 / `cancelled` → `media.upload.aborted`，其它原因 → `media.upload.failed`（`OPENVOD_ERROR` = reason） | `400` 缺 id；`409` 已产生转码产物（改走 `DELETE /api/admin/media/{id}`）；`500` |
| `POST /api/admin/media/upload?filename=<name>&title=<可选展示名>` | **原始字节流**（`Content-Type` 任意，流式接收） | 正常 `201 {duplicate:false, id, title, type, ext, key, size, metadata}`；同内容已有媒资 → 删除本次对象与占位行，返回 `200 {duplicate:true, existing:{id,title,type}}`（ADR-0032）。**旧流式端点，管理端 2026-11-17 起不再调用（保留兼容）**，**不触发上传事件**（元数据就绪仍会触发）；上传完毕后异步自动生成元数据（2026-09-30）：响应**立即返回**、`metadata = {status:"pending"}`，探测在响应发送后由后台任务执行（Next `after()`：ffprobe → `metadata/{id}/probe.json` + `media.probe` / `duration_ms`）——best-effort，失败只告警（可手动 `POST /{id}/metadata` 重跑）；管理端以**递增间隔轮询详情**直至 `probe` 就绪（约 30s 上限） | `400` 空体 / 缺 `filename` / 无法识别扩展名；`500` 存储或 DB 失败（自动探测失败**不算**上传失败） |
| `GET /api/admin/media/{id}` | 路径 `id` 为纯数字 | `200` 详情：`{id, title, mediaType, status, ext, size, lastModified, uploadedAt\|null, createdAt, updatedAt, durationMs, posterKey, sourceKey, probe, custom{category,description,tags}, customMetadata, customData, assets{...}, products[], productSettings{visible_template_ids,default_template_id}}`（`mediaType` 见 ADR-0023；`probe` 含音频字段；`customMetadata` 为独立 key-value 自定义元数据） | `400` ID 形状非法；`404` 媒资不存在 |
| `PATCH /api/admin/media/{id}` 🆕 | `UpdateMediaRequest`（见下） | `200` 按传入字段增量返回：`{id, title?, custom?, customMetadata?, customData?, customDataKey?, customDataWritten?}` | `400` 校验失败 / 至少一字段；`404` 媒资未入库或分类不存在；`500` |
| `DELETE /api/admin/media/{id}` | — | `200 {removed: boolean}`；删除成功后触发 `media.deleted` | `400` ID 形状非法；`500` |
| `DELETE /api/admin/media/batch`（2026-12-26 增） | `BatchDeleteMediaRequest`：`{ids: string[]}`（1–200，去重） | `200 {deleted: string[], failed: [{id, message}]}`；逐条删除，成功项逐条触发 `media.deleted`；审计 `media.batch_delete` | `400` 校验失败；部分失败在 `failed` 回报 |
| `PATCH /api/admin/media/batch`（2026-12-26 增） | `BatchUpdateMediaRequest`（按 `field` 区分）：`{field:"category", ids: string[], category_id: string\|null}`（`null` = 迁回默认分类「其他」）或 `{field:"custom_metadata", ids: string[], custom_metadata: Record<string,string>, overwrite?: boolean}`（默认合并写入，`overwrite=true` 整体替换） | `200 {updated: string[], failed: [{id, message}]}`；分类修改逐条重算投影并导出 `custom.json`；自定义元数据修改逐条写入后同步导出；审计 `media.batch_category_update` / `media.batch_custom_metadata_update`。管理端「修改全部」走本端点；「单独修改」逐条调用 `PATCH /api/admin/media/{id}` | `400` 校验失败；分类不存在 / 类型不符等按条回报在 `failed` |
| `GET /api/admin/media/{id}/original` | — | `302` → 对象存储预签名 GET（TTL 600s，可经 `STORAGE_CDN_BASE_URL`）；响应 `no-store` | `404` 原始文件不存在 |
| `GET /api/admin/media/{id}/cover` | — | `302` → 预签名 GET（600s）；`no-store` | `404` 未设置封面 |
| `POST /api/admin/media/{id}/cover?filename=<name>` | **原始图片字节流**（jpg/png/webp/gif/avif） | `201 {key}` | `400` 空体 / 缺 filename / 非图片；`404` 媒资未入库；`500` |
| `POST /api/admin/media/{id}/metadata` | —（无 body） | `200 {id, probeKey, summary}`（ffprobe 摘要；`probeKey = metadata/{id}/probe.json`）；**上传完毕后由 upload 接口异步自动触发**（2026-09-30，响应后后台执行），此端点用于**手动重跑**（幂等覆盖） | `404` 媒资 / original 缺失；`500` 缺 ffprobe、预签名失败 |
| `POST /api/admin/media/{id}/preview-play` | `{template_id?: string}`（`""` = 显式旧布局；缺省 = 自动选择） | `200 {sid, manifest_url, expires_at, template_id, encrypted, browser_cors_ok}`（管理端以预览账号换分发端签名 URL，**不出密钥**） | `501` 未配置预览账号；`502` 分发端不可达；分发端错误码透传（404→404，其余→409） |
| `PATCH /api/admin/media/{id}/product-settings`（2026-11-15 增） | `UpdateMediaProductSettingsRequest`：`{visible_template_ids?: string[]\|null, default_template_id?: string\|null}`（缺省 = 不修改；`null` / `[]` = 全部展示） | `200 {productSettings}`；只影响分发端 `play` 的 `templates[]` 与自动选择，不删产物、不改鉴权；审计 `media.product_settings_update` | `400` 校验失败（默认产物不在展示范围）/ 模板产物不存在；`404` 媒资未入库；`500` |
| `POST /api/admin/media/{id}/transcode` | `{template_ids: string[]}`（1..10，去重保序） | `202 {jobs:[{job_id, template_id, template_name, watermark_id\|null, status:"QUEUED"}]}` | `400` zod / 加密但非 HLS / `keep_original` 模板却关联水印 / 图片水印未上传图；`404` 媒资 / original / 模板 / 水印缺失；`409` 同媒资同模板已有未终结任务 |
| `DELETE /api/admin/media/{id}/products/{templateId}` | `templateId` = 模板 cuid 或字面量 `legacy` | `200 {deleted, bytes}` | `400` 形状非法；`404` 产物不存在；`409` 该模板有进行中任务 |

#### 🆕 `PATCH /api/admin/media/{id}`（重命名 + 自定义元数据 + 自定义上传时间）

请求（`contracts UpdateMediaRequest`，至少一个字段，否则 400）：

| 字段 | 类型 / 约束 | 语义 |
|---|---|---|
| `title` | `string`，trim 后 1..191 | **重命名**：只改 `media.title`，绝不动 `original` 文件名与媒资 ID（审计 `media.rename`） |
| `description` | `string \| null`，≤ 191（`MEDIA_DESCRIPTION_MAX`） | **视频（媒资）自身的描述**；`null` = 清空。与分类描述（`media_categories.description`，见 §1.2）完全独立 |
| `tags` | `string[] \| null`，≤ 20 张（`MEDIA_TAGS_MAX`）、每张 trim 后 1..32（`MEDIA_TAG_LENGTH_MAX`） | 业务标签；`null` / `[]` = 清空；服务端去首尾空白、按首现顺序去重 |
| `category_id` | `string \| null` | 归属分类；**`null` = 归入默认分类「其他」**；给具体 id 时分类必须存在（否则 404） |
| `custom_metadata` 🆕 | `Record<string,string> \| null`，最多 50 项；键 trim 后 1..64 且不重复；值 ≤512 | **独立自定义元数据（key-value）**，音视频通用，与分类 / 描述 / 标签分开存储；整体替换，`null` / `{}` = 清空 |
| `uploaded_at` 🆕 | ISO 8601 字符串（`Z` / 带时区偏移）`\| null` | **自定义上传时间**（spec.md §3.1）；`null` = 恢复默认（回退存储对象原始写入时间）。影响管理端「上传时间」展示与分发端列表排序回退链，**不进入**自定义元数据投影 / 分发端下发（审计 `media.uploaded_at_update`） |

副作用（`description` / `tags` / `category_id` / `custom_metadata` 任一命中，审计 `media.metadata_update`）：

1. 重算分类 / 描述 / 标签投影（保留白名单外扩展键）并写入 / 合并独立自定义元数据 → 写 `media.custom_data`（独立自定义元数据存放于 `custom_data.custom_metadata`）；
2. best-effort 导出 `metadata/{id}/custom.json`（失败只在响应里 `customDataWritten=false`，**不回滚 DB**）。

请求 / 响应示例：

```http
PATCH /api/admin/media/55395830
Content-Type: application/json
Cookie: <better-auth session>

{ "category_id": "cmueca653000191r0p1l7vctq", "description": "演唱会 4K 母版", "tags": ["4K", "HDR"] }
```

```json
{
  "id": "55395830",
  "custom": {
    "category": { "id": "cmueca653000191r0p1l7vctq", "name": "HDR雷霆大闪光", "path": "音视频测试 / HDR雷霆大闪光" },
    "description": "演唱会 4K 母版",
    "tags": ["4K", "HDR"]
  },
  "customData": {
    "category": { "id": "cmueca653000191r0p1l7vctq", "name": "HDR雷霆大闪光", "path": "音视频测试 / HDR雷霆大闪光" },
    "description": "演唱会 4K 母版",
    "tags": ["4K", "HDR"]
  },
  "customDataKey": "metadata/55395830/custom.json",
  "customDataWritten": true
}
```

> 上传新媒资时即写入默认分类「其他」的投影（新媒资不留空，spec.md §8.1）；纯 `title` 请求不回传 `custom*` 字段。

---

### 1.2 🆕 分类（独立模块，无限层级）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/categories?kind=<VIDEO\|AUDIO>` | 可选 `kind` 过滤（缺省返回全部） | `200 {total, items[]}`；条目 = `{id, kind:"VIDEO"\|"AUDIO", name, description\|null, parent_id\|null, sort_order, is_system, media_count, descendant_media_count, created_at, updated_at}`（ADR-0025） | `500` |
| `POST /api/admin/categories` | `CreateMediaCategoryRequest`（`kind` 默认 `VIDEO`） | `201 {item}` | `400` zod / 父子类型不一致；`404` 上级分类不存在；`409` 同类型同级重名 |
| `PATCH /api/admin/categories/{id}` | `UpdateMediaCategoryRequest`（partial，至少一字段） | `200 {item, refreshed_media}` | `400` zod；`404` 分类不存在 / 上级不存在；`409` 同级重名 / 环路 |
| `DELETE /api/admin/categories/{id}` | — | `200 {id, name, affected_media, moved_to, refreshed_media}` | `404` 分类不存在；`409` 系统默认分类 / 有子分类 |

字段语义：

| 字段 | 说明 |
|---|---|
| `kind` | `VIDEO` / `AUDIO`（ADR-0025）：视频 / 音频各一棵分类树、各自一个默认「其他」；**创建后不可修改**，父子必须同类型 |
| `name` | trim 后 1..64（`MEDIA_CATEGORY_NAME_MAX`）；**同一类型、同一上级下唯一**（顶级也一样，顶级 `parent_id IS NULL` 的唯一性靠应用层） |
| `description` | ≤ 191（`MEDIA_CATEGORY_DESCRIPTION_MAX`）；`null` = 清空 |
| `parent_id` | 上级分类；缺省 / `null` = 顶级；**无限层级**；移动时禁止环路（不得挂到自身或自身子孙下 → 409） |
| `sort_order` | 同级排序，0..10000（越小越靠前） |
| `is_system` | **只读**：系统默认分类「其他」为 `true` → 不可删除；未知字段不接受 |
| `media_count` | **直属**媒资数（未设置分类的历史媒资计入「其他」） |
| `descendant_media_count` | 含子孙分类的媒资数（**保留字段**：当前管理端不展示，仅 API 返回） |
| `moved_to` | 删除响应字段：被迁出媒资的目标分类 id（系统默认分类「其他」） |

行为规则（spec.md §8.1，ADR-0016）：

- **系统默认分类「其他」** 由系统保证存在（MySQL 迁移插入；SQLite / 历史库运行时幂等补建），
  未设置分类的媒资默认归入它；**不可删除**，可改名 / 移动 / 排序。
- **改名 / 移动**会刷新受影响媒资（该分类子树 + 默认分类场景下的历史空值行）的 `custom_data` 投影，
  响应中的 `refreshed_media` 即刷新条数。
- **删除**不删媒资：该分类下的媒资先迁入「其他」，再删分类，并刷新其投影。

示例：

```http
POST /api/admin/categories
{ "name": "纪录片", "description": "非虚构内容", "parent_id": null, "sort_order": 10 }
→ 201 { "item": { "id": "cmu…", "name": "纪录片", "parent_id": null, "sort_order": 10, "is_system": false,
                  "media_count": 0, "descendant_media_count": 0, "created_at": "…", "updated_at": "…" } }
```

```http
PATCH /api/admin/categories/cmu…
{ "parent_id": "cmu…movie", "sort_order": 0 }        # 移动 + 同级排序
→ 200 { "item": { … }, "refreshed_media": 12 }        # 12 个媒资的 path 快照已同步
```

```http
DELETE /api/admin/categories/cother00000000000000000    # 默认分类
→ 409 { "error": { "code": "bad_request", "message": "「其他」是系统默认分类（未设置分类的媒资归属它），不可删除" } }
```

---

### 1.3 字幕（spec.md §7）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/media/{id}/subtitles` | — | `200 {items[]}`；轨道 = `{id, lang, source_format:"VTT"\|"SRT"\|"LRC", label, is_default, status, bytes, content_version, storage_key, storage_ok\|null, created_at, updated_at}` | `400` ID 形状；`404` 媒资未入库 |
| `POST /api/admin/media/{id}/subtitles?lang=<BCP-47>&label=<名>&is_default=<true\|1>` | **原始字幕字节流**（`.vtt` / `.srt` / `.lrc` 自动识别，统一转 WebVTT 存储，≤5 MiB，ADR-0024） | `201 {item}` | `400` 空体 / 语言标签非法 / 字幕校验失败 / 音频媒资不接受字幕（请用 TTML 歌词）；`409` 同媒资同语言；`404` 媒资未入库 |
| `PATCH /api/admin/media/{id}/subtitles/{trackId}` | `{label?, lang?, is_default?}`（至少一字段） | `200 {item}` | `400`；`409` 改语言撞轨；`404` 轨道不存在 |
| `DELETE /api/admin/media/{id}/subtitles/{trackId}` | — | `200 {removed: true, item}` | `404` |
| `GET /api/admin/media/{id}/subtitles/{trackId}/content` | — | `200` 原始字节，`Content-Type: text/vtt; charset=utf-8`，`no-store` | `404` 轨道 / 对象缺失 |
| `PUT /api/admin/media/{id}/subtitles/{trackId}/content` | **原始字幕字节流**（同校验管道） | `200 {item}`（就地覆盖同一对象，键不变；`content_version` +1，ADR-0009 2026-11-13 修订） | `400` 校验失败 / 音频媒资不接受字幕；`404` |

语言按 BCP-47（输入兼容 `zh_CN` / `en_US`，服务端归一化）；首条轨道自动成为默认轨；`trackId` 为 cuid 形状。音频媒资（`mediaType=AUDIO`）不再提供字幕上传，只用 TTML 歌词。

### 1.3b TTML 歌词轨（ADR-0024，与字幕分开）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/media/{id}/lyrics` | — | `200 {items[]}`；轨道 = `{id, label, is_default, status, bytes, content_version, storage_key, storage_ok\|null, created_at, updated_at}` | `400` ID 形状；`404` 媒资未入库 |
| `POST /api/admin/media/{id}/lyrics?label=<名>&is_default=<true\|1>&filename=<可选文件名>` | **原始 TTML 字节流**（原样存储，≤5 MiB；`filename` 提供时只接受 `.ttml`） | `201 {item}`；落 `proceed/{id}/lyrics/{trackId}.ttml` | `400` 空体 / 非 UTF-8 / 非 TTML（根元素须为 `<tt>`）/ 非 `.ttml` 扩展名 / 展示名非法；`404` 媒资未入库 |
| `PATCH /api/admin/media/{id}/lyrics/{trackId}` | `{label?, is_default?}`（至少一字段） | `200 {item}` | `400`；`404` 轨道不存在 |
| `DELETE /api/admin/media/{id}/lyrics/{trackId}` | — | `200 {id}` | `404` |
| `GET /api/admin/media/{id}/lyrics/{trackId}/content` | — | `200` 原始 TTML，`Content-Type: application/ttml+xml; charset=utf-8`，`no-store` | `404` 轨道 / 对象缺失 |
| `PUT /api/admin/media/{id}/lyrics/{trackId}/content` | **原始 TTML 字节流** | `200 {item}`（就地覆盖，`content_version` +1） | `400` 校验失败；`404` |

歌词轨**多轨按独立 `id` 区分，不按语言**：同一媒资可挂多条，`label` 只作展示名。渲染由播放器侧完成（AMLL），服务端只负责存取与鉴权。

---

### 1.4 转码模板（ADR-0014；水印关联见 spec.md §10 / ADR-0018）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/templates` | — | `200 {total, items[]}`（`createdAt` 倒序）；模板 = `{id, name, description\|null, kind:"VIDEO"\|"AUDIO", keep_original, encrypt, format:"HLS", params\|null, is_default, watermark_id\|null, created_at, updated_at}`（`kind` 见 ADR-0023） | `500` |
| `POST /api/admin/templates` | `CreateTranscodeTemplateRequest` | `201 {item}` | `400` zod / 加密但非 HLS / `keep_original` 与 `watermark_id` 并存 / 图片水印未上传图；`404` 水印不存在；`409` 模板名已存在 |
| `GET /api/admin/templates/{id}` | — | `200 {item}` | `404` |
| `PATCH /api/admin/templates/{id}` | `UpdateTranscodeTemplateRequest`（partial，`watermark_id: null` = 解除关联） | `200 {item}` | `400` zod / 加密-格式非法 / 从「保持原视频」切回转码须同时给 `params` / 水印两层校验；`404`；`409` 重名 |
| `DELETE /api/admin/templates/{id}` | — | `200 {id}` | `404` |

`params`（`TranscodeTemplateParams`）：`codec: libx264|libx265`；`bitrate_kbps`(100..200000) 与 `crf`(0..51) **二选一**；
`fps?`(1..240)、`preset?`(ultrafast…veryslow)、`audio_bitrate_kbps`(32..320，默认 128)、
`resolutions`(1..10，`{mode:"fixed",width,height}` / `{mode:"adaptive",max_width?,max_height?}` /
`{mode:"source"}` 保持原分辨率——2026-10-05 增：恒取源尺寸、不缩放，是否执行由帧率 / 码率维度判定，spec.md §5.4)。
`keep_original=true`（只加密流程）时 `params` 落 `NULL`。

**音频模板（`kind:"AUDIO"`，ADR-0023）** 的 `params` 是另一套 schema（`AudioTemplateParams`）：
`{codec:"aac", bitrate_kbps:32..320, sample_rate?:8000..192000, channels?:1..8}`；无 `resolutions` / `fps` / `preset`，
`keep_original` 恒 false、`watermark_id` 恒 null（纯音频无画面）。产物为单档 audio-only HLS。

`watermark_id`（可选，spec.md §10.4）：关联一个水印模板，转码时由 Worker 烧录进每档画面；
`keep_original=true` 时恒为 `null`（`-c copy` 不解码，无法叠加画面）。两层校验：

- 模板保存（`templates.ts::assertWatermarkLink`）与任务发起（`transcode-submit.ts`）各校验一次；
- 拒绝条件一：`keep_original=true && watermark_id != null` → `400`；
- 拒绝条件二：指向图片型水印但 `image_key` 为空（未上传图）→ `400`。

submit 时水印内容**现读现快照**进 `transcode_jobs.template_snapshot.watermark`——水印参数（锚点 / 偏移 / 透明度 / 混合 / 文字等）的修改对**下一次发起**生效；已入队任务不受水印参数后续变更影响。**重启任务时快照按当前模板与水印重建**（2026-11-15 修订，ADR-0014 补充）：改完配置再重启即生效；模板 / 水印已被删除时沿用入队时快照；新模板配置非法（`keep_original` + 水印、图片水印未传图）则拒绝重启。唯一例外是图片**字节**：快照只固化 `image_key` / 宽高等元数据，字节在 Worker 执行时按 key 现取——同扩展名换图时未执行的任务会烧**新图**；换扩展名会删除旧键，未执行的任务将失败（键版本化属演进项）。已产出内容永远不受影响（水印已烧进像素）。

---

### 1.4b 水印模板（spec.md §10 / ADR-0018）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/watermarks` | — | `200 {total, items[]}`（`createdAt` 倒序）；条目 = `{id, name, description\|null, type, params, image_ext\|null, image_key\|null, image_bytes\|null, image_width\|null, image_height\|null, image_status:"ready"\|"missing", referenced_by, created_at, updated_at}` | `500` |
| `POST /api/admin/watermarks` | `CreateWatermarkRequest` | `201 {item}` | `400` zod（`params` 至少给宽或高 / 颜色 / 字号 / 偏移越界 / 含控制字符或单引号）；`409` 模板名已存在 |
| `GET /api/admin/watermarks/{id}` | — | `200 {item}`（+ `referenced_by`） | `404` |
| `PATCH /api/admin/watermarks/{id}` | `UpdateWatermarkRequest`（partial；`params.type` 不可改） | `200 {item}` | `400` zod / 改类型；`404`；`409` 重名 |
| `PUT /api/admin/watermarks/{id}/image` | **原始图片字节流**（`application/octet-stream`，≤ 2 MiB） | `200 {item}`（`image_*` 列由 ffprobe 探测回填；同键覆盖式 PUT，扩展名变化时删旧对象） | `400` 空体 / 超限 / 非 png·jpg·webp（**按内容识别**）/ 探测不出宽高 / 文字型无图片资产；`404` |
| `GET /api/admin/watermarks/{id}/image` | — | `302` → S3 预签名（`STORAGE_CDN_BASE_URL` 替换 origin） | `404` 文字型或图片未上传 |
| `DELETE /api/admin/watermarks/{id}` | — | `200 {id, removed_objects}` | `404`；`409` 正被 N 个转码模板引用（先解除关联；DB 侧 `SetNull` 兜底） |

`params`（`WatermarkParams`，按 `type` 判别联合，公共字段 `anchor`（九宫格 9 值）/ `offset_x`/`offset_y`（−4096..4096，默认 0）/ `opacity`（0..100，默认 100）/ `blend`（`normal` 默认 | `overlay`））：

- **图片**：`size` = `{mode:"pixels",width?,height?}`（1..7680；两项精确缩放，单项按 `image_width`/`image_height` 等比）或 `{mode:"percent",width?,height?}`（1..100，占画面宽/高百分比）；
- **文字**：`text`（1..64 字符，trim 后非空，不含控制字符与单引号 `'`，后者是 ffmpeg 约束）、`font`（`sans`/`sans_bold`/`serif`）、`color`（`#RRGGBB`）、`shadow`（`null` 或 `{color, offset_x −100..100, offset_y −100..100}`）、`size` = `{mode:"pixels",size}`（字号 4..512）或 `{mode:"percent",size}`（输出高度百分比 1..100）。

> 图片未上传（`image_status="missing"`）的模板**不可被转码模板关联**。删除水印模板不影响已产出内容；更新水印需重新转码才生效。

---

### 1.5 密钥（spec.md §4；**永不返回密钥材料**）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/keys` | — | `200 {total, items[]}`；条目 = `{media_id, title\|null, media_status\|null, kid, method, mk_ver, created_at, proceed_objects\|null}` | `500`（`MASTER_KEYS` 缺失/非法同为 500） |
| `GET /api/admin/keys/{mediaId}` | `mediaId` 纯数字 | `200 {item}`（+ `iv`、`active_sessions`） | `400` ID 形状；`404` 该媒资无密钥 |
| `DELETE /api/admin/keys/{mediaId}` | — | `200 {media_id}` | `400`；`404`；`409` 存在未过期播放会话（先吊销） |
| `GET /api/admin/keys/mk` | — | `200 {active_ver, versions:[{ver,keys}], total_keys}`（仅版本与密钥数量，不回显密钥） | `500` |
| `POST /api/admin/keys/rotate-mk` | `{from_ver?: number}`（缺省 = 全部非 active 版本） | `200 {rotated, failed, to_ver, errors[{media_id,kid,message}]}` | `400` zod；`500` |
| `POST /api/admin/keys/{mediaId}/rotate` | `{}` | `202 {media_id, kid, jobs:[{job_id,template_id,template_name,status}], skipped:[{template_id\|null,template_name\|null,reason}]}`（CEK 轮换，2026-11-13） | `400` 无可轮换加密产物 / 有进行中任务；`404` 该媒资无密钥；`409` 轮换或转码进行中 |

> 删除密钥后已加密分片**无法解密**（需重转码）；MK 轮换只重封装 `wrapped_cek`，**不动媒体字节**。
> **CEK 轮换**（spec.md §4.4）：管理端生成一次新密钥并固化进本批全部轮换任务（`transcode_jobs.key_plan`），每个有产物的**加密**模板各入队一条重转码任务；Worker 产物上传成功后整行替换 `hls_keys`。任务全部完成前为短时维护窗口（部分产物可能不可播）；失败任务可重启，重启复用同一把计划密钥（幂等）。

---

### 1.6 转码任务

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/jobs` | —（内部固定取 200 条） | `200 {total, items[]}`；任务 = `{id, media_id, media_title\|null, status, template_id\|null, template_name\|null, attempts, progress\|null, lease_active, cancel_requested_at\|null, last_error\|null, created_at, started_at\|null, probing_at\|null, downloading_at\|null, encoding_at\|null, packaging_at\|null, finished_at\|null}`；`status ∈ QUEUED\|PROBING\|DOWNLOADING\|ENCODING\|PACKAGING\|DONE\|FAILED\|CANCELLED`；`progress` = 当前阶段百分比（0–100，仅 `DOWNLOADING` / `ENCODING` 阶段有值，其余为 `null`）；`probing_at` / `downloading_at` / `encoding_at` / `packaging_at` 为各阶段起点（2026-12-19 任务时间线，旧任务 / 未进入阶段为 `null`） | `500` |
| `GET /api/admin/jobs/stream` | —（SSE） | `200 text/event-stream`；头 `Cache-Control: no-store, no-transform`、`X-Accel-Buffering: no`；事件 `jobs`（全量快照，连上即回放）、`ping`（15s 保活）；**10 分钟主动断开**由 EventSource 重连 | `401`（JSON 信封，非 SSE 流） |
| `POST /api/admin/jobs/{id}/stop` | — | `200 {id, status, cancelling}`：未执行（QUEUED / 租约过期）→ 直接 `status="CANCELLED"`；执行中 → 只写 `cancel_requested_at`、`cancelling=true`（worker 2s 内中断并落 `CANCELLED`） | `404`；`409` 已终结 / 取消请求已在等待中 |
| `DELETE /api/admin/jobs` | `{ids: string[]}`（1–200，去重；**仅非进行中** DONE / FAILED / CANCELLED 可删） | `200 {deleted, skipped[]}`：`skipped` = `{id, reason}`（进行中 / 不存在），不整体失败；只删任务行，产物与 `hls_keys` 不动 | `400` 参数不合法或空数组；`500` |
| `POST /api/admin/jobs/{id}/restart` | — | `200 {id, status:"QUEUED"}`（`attempts=0`、清 `cancel_requested_at` / 错误 / 租约）；仅 `FAILED` / `CANCELLED` 可重启。`template_snapshot` 按**当前**模板与水印重建（2026-11-15，ADR-0014 补充）：模板 / 水印已删则沿用入队时快照；新模板配置非法 → `400`；CEK 轮换任务模板改不加密 → `409`。审计 detail 记 `snapshot: refreshed\|kept` | `404`；`400`；`409` 不可重启 |
| `GET /api/admin/jobs/{id}/logs?after=<seq>` | 查询参数 `after`（上次拿到的 `seq`，缺省 0） | `200 {seq, tail}`：Worker / 管理端本机执行器每 2s 有变化才覆盖写 `logs/{jobId}.json`（最近 48KB）并递增 `seq`（ADR-0031）；旧任务对象缺失时回退 `transcode_jobs.log_tail` / `log_seq`；`seq` 未变时 `tail=null`（不重传文本）；`no-store` | `404` 任务不存在 |

---

### 1.7 播放端用户（响应绝不含 `password_hash`）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/users` | — | `200 {total, items[]}`；用户 = `{id, username, display_name\|null, status, max_concurrent_sessions, concurrency_mode, distribution_policy\|null, active_sessions, last_login_at\|null, created_at, updated_at}` | `500` |
| `POST /api/admin/users` | `{username(^[a-zA-Z0-9._-]{3,32}$), password(≥8 且 ≤72 字节), display_name?≤64（缺省 / null / 空串 = 沿用用户名）, max_concurrent_sessions?(默认 0), concurrency_mode?(limit \| unlimited，默认 limit), distribution_policy?(缺省 null), status?(默认 ACTIVE)}` | `201 {item}` | `400`；`409` 用户名已存在 |
| `GET /api/admin/users/{id}` | — | `200 {item}` | `404` |
| `PATCH /api/admin/users/{id}` | `{display_name?, status?, max_concurrent_sessions?, concurrency_mode?, distribution_policy?}`（至少一字段；display_name 传 null / 空串 = 回退沿用用户名；distribution_policy 传 null = 恢复默认） | `200 {item, revoked_sessions}` | `400`；`404` |
| `GET /api/admin/distribution-options` | — | `200 {categories:[{id,name,parent_id,kind:"VIDEO"\|"AUDIO",is_system}], templates:[{id,name,kind:"VIDEO"\|"AUDIO"}]}`（只读，供策略表单选择；表单按分发类型过滤模板） | `500` |
| `DELETE /api/admin/users/{id}` | — | `200 {id, username, revoked_sessions}` | `404` |
| `POST /api/admin/users/{id}/password` | `{password}`（≥8、≤72 字节） | `200 {id, username, revoked_sessions}`（bcrypt cost 12 + 同步吊销会话） | `400`；`404` |
| `POST /api/admin/users/{id}/revoke-sessions` | — | `200 {id, username, revoked_sessions}`（分发端 ≤60s 收敛） | `404` |

`max_concurrent_sessions = 0` 表示不限；`ACTIVE → DISABLED` 会立即吊销该用户全部未过期播放会话。

> **分发策略（2026-11-26 实现，[delivery-policy.md](./delivery-policy.md) / ADR-0022；ADR-0025 增媒资类型与歌词）**：`Users` 含
> `concurrency_mode`（`limit` \| `unlimited`）与 `distribution_policy`（可空 JSON：`{list_scope:{mode:"all"\|"categories"\|"media"\|"none", category_ids[], media_ids[]}, allow_list:boolean, template_ids:string[]\|null, subtitles:boolean, lyrics:boolean, media_types:("VIDEO"\|"AUDIO")[], allow_original:boolean}`）。
> `POST` / `PATCH` 都接受这两个字段（新建即可配；PATCH 缺省 = 不修改，`null` = 恢复默认）；
> `list_scope.mode=categories` 时 `category_ids` 不能为空、`mode=media` 时 `media_ids` 不能为空（`400`）；`media_types` 至少一项；`allow_original` 缺省 `false`（ADR-0026）。
> **分发类型**：只选 `VIDEO` 的账号拿不到音频媒资（列表不出现、详情 / play / 清单 / 密钥 / 字幕 / 歌词一律 `404`），反之亦然。
> 分发端逐层校验：列表按类型与范围过滤、详情 / play 越界 `404`、产物 / 字幕 / 歌词被拒 `403`
> （`template_not_allowed` / `subtitle_not_allowed` / `lyrics_not_allowed`），清单 / 密钥 / `.vtt` / `.ttml` 同样复核。

---

### 1.8 统计与系统设置

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/stats` | — | `200 {media{total,ready,not_ingested}, jobs{active,queued,probing,downloading,encoding,packaging}, users{total,active,disabled}, storage{used_bytes}, subtitles{total,media_count}, products{total,media_count}, metadata{total,probe,custom,other}}` | `500` |
| `GET /api/admin/releases?page=<n>` | 查询参数 `page`（默认 1） | `200 {items[{tag,title,body,published_at,is_latest,is_prerelease,url}], total, page, page_size}`；每页 10 条，数据实时取自 CNB 公开 Releases 页（无需 Token，无构建期快照） | `502` 上游不可用或页面结构变化 |
| `GET /api/admin/settings?group=<playback\|storage\|delivery\|login\|security\|worker\|probe>` | — | `200 {group, revision, fields[{key,label,value\|null,source:"db"\|"env"\|"default",secret,configured,overridden}], restart_required[]}`（`secret` 字段 `value` 恒 `null`）；`group=playback` 另附兼容字段 `playback_base_url` / `env_public_base_url` | `400` 未知分组；`500` |
| `PUT /api/admin/settings` | `Content-Type: application/json`；`{group, revision, values{key:value}}`（≤64 KiB；兼容旧调用 `{playback_base_url}`） | `200` 同 GET 结构 | `400` 未知分组 / 缺 revision / 未登记键 / 无修改 / 约束不满足；`403` Origin 或 `sec-fetch-site: cross-site`；`409` revision 冲突；`413` / `415`；`500` |
| `GET /api/admin/status-probe?hours=<1..24>` | 查询参数 `hours`（默认 24） | `200 StatusProbeResponse`：`{enabled, interval_sec, delivery{status,checked_at,latency_ms,error}, worker{status,supported,checked_at,latency_ms,error,last_seen_at}, history{delivery[],worker[]}}`；`interval_sec` 为探测设置里的当前间隔（5–600，默认 300）；样本 = `{at, ok, latency_ms\|null, error\|null}`；`status ∈ ok\|down\|unknown\|unsupported`；Worker 仅 `transcode_executor=worker` 且 `worker_mode=resident` 时 `supported=true`；只保留最近 24 小时数据；`no-store` | `500` |
| `POST /api/admin/status-probe` | 无请求体（需开启状态探测） | `200 StatusProbeResponse`：立即探测一次并返回最新状态与历史 | `400` 未开启 / 未配置存储；`403` Origin 或 `sec-fetch-site: cross-site`；`500` |

分组字段：`playback`（`playback_base_url, jwt_ttl_sec, playback_session_ttl_sec, playback_manifest_ttl_sec,
playback_subtitle_ttl_sec, cors_origins, delivery_preview_username, delivery_preview_password`）、
`storage`（`s3_endpoint, s3_region, s3_bucket, s3_access_key_id, s3_secret_access_key, s3_force_path_style,
storage_root_prefix`）、`delivery`（**分发设置**：`storage_sign_mode, storage_cdn_base_url,
storage_cdn_auth_key, storage_cdn_auth_type, storage_cdn_auth_param, storage_cdn_auth_token_param,
storage_cdn_auth_time_param, storage_cdn_auth_ttl_sec,
storage_custom_signer`——CDN 加速与资产 URL 签名方式（ADR-0019）：`storage_sign_mode` ∈
`s3_presign`（默认）| `cdn_url_auth` | `custom`，`storage_cdn_auth_key` 为 secret（MK 封装），
`storage_cdn_auth_type` ∈ `a` | `b` | `c` | `d` | `v`（默认 `a`，与 CDN 控制台 Token 鉴权「鉴权方式」一致），
`storage_cdn_auth_param` 默认 `sign`（方式 A 的鉴权参数名）、`storage_cdn_auth_token_param` /
`storage_cdn_auth_time_param` 默认 `token` / `t`（方式 D 的两个参数名，两者不可相同），
`storage_cdn_auth_ttl_sec` 60–604800，`storage_custom_signer` 默认 `custom`；`cdn_url_auth` 保存时强制
校验加速域名与边缘密钥齐备）、`login`（`oidc_issuer, oidc_client_id, oidc_client_secret`；
登录方式与「重置登录密码」UI 同页维护，密码走 better-auth `/api/auth/change-password`）、
`security`（`admin_base_url, admin_trusted_origins, admin_session_ttl_sec, url_sign_key_kid, url_sign_key_hex,
better_auth_secret`）、`probe`（**探测设置**：`status_probe_enabled, status_probe_interval_sec`，ADR-0031，概览页状态探测卡片与 `/settings/probe` 共用）、
`worker`（`worker_poll_interval_ms, worker_lease_ms, worker_max_attempts, media_id_length`）。
敏感值经 MK 封装后入库；写入审计 `settings.update`（secret 值标记 `[redacted]`）。

### 1.9 生命周期 Hook（ADR-0027）

| 端点 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|
| `GET /api/admin/hooks` | — | `200 {total, can_run_as_root, items[]}`；条目 = `HookDTO` + `latest_delivery`（摘要或 `null`） | `500` |
| `POST /api/admin/hooks` | `CreateHookRequest` | `201 {item}`；审计 `hook.create`（不含脚本正文） | `400` 校验失败 / 跨模块事件 / 脚本超 64 KiB；`500` |
| `GET /api/admin/hooks/{id}` | — | `200 {item}` | `404` |
| `PATCH /api/admin/hooks/{id}` | `UpdateHookRequest`（字段缺省 = 不修改，含 `enabled`） | `200 {item}`；审计 `hook.update` | `400` / `404` |
| `DELETE /api/admin/hooks/{id}` | — | `200 {id}`；交付历史保留（`hook_id` 置空） | `404` |
| `POST /api/admin/hooks/{id}/test` | `{event}`（必须是该 Hook 已订阅的事件） | `200 {item}`；`HookDeliveryDetail`，`is_test=true` | `400` 未订阅 / 未知事件；`404`；`409` |
| `GET /api/admin/hook-deliveries?hook_id=&event=&status=&is_test=&limit=` | 查询参数均可选；`limit` 默认 100、上限 200 | `200 {total, items[]}`；读取前把超过 5 分钟的 `PENDING` / `RUNNING` 标记为 `FAILED`（`error=stale`） | `400` 未知事件 / 状态；`500` |
| `GET /api/admin/hook-deliveries/{id}` | — | `200 {item}`；含 `payload` / `stdout` / `stderr` | `404` |
| `POST /api/admin/hook-deliveries/{id}/retry` | — | `200 {item}`；复制原 payload、使用 Hook 当前脚本与运行时，`attempt` 递增 | `404`；`409` Hook 已删除 / 停用 |
| `DELETE /api/admin/hook-deliveries` | — | `200 {deleted}`；删除超过 30 天的记录 | `500` |

`CreateHookRequest` 字段：

| 字段 | 类型 / 约束 | 说明 |
|---|---|---|
| `name` | string，trim 后 1..100 | 列表展示名 |
| `events` | `HookEventName[]`，1..注册表长度，不可重复，必须同模块 | 转码事件在 worker 执行，媒资 / 用户事件在 admin 执行；`transcode.cancelled` 可能由 admin 派发（排队任务直接取消） |
| `script` | string，非空，UTF-8 ≤ 64 KiB | 脚本原文；保存不执行 |
| `runtime` | `"BASH"`（默认）\| `"BUN"` | BASH 用 `bash` 跑 `.sh`；BUN 用 Bun 跑 Node.js / TypeScript（`.ts`） |
| `run_as` | `"CURRENT"`（默认）\| `"ROOT"` | root 仅执行进程为 root 时可用 |
| `timeout_ms` | int，1000..60000，默认 10000 | 超时杀整个进程组 |
| `sort_order` | int，0..9999，默认 0 | 同一事件按此串行 |
| `enabled` | boolean，默认 true | 关闭后事件不再匹配 |

`HookDeliveryDetail` = 摘要字段 + `payload`（JSON）/ `stdout` / `stderr`；摘要含 `run_as` 与实际 `runtime` 快照；状态 `PENDING` / `RUNNING` / `SUCCESS` / `FAILED` / `TIMEOUT`。事件名、变量与 payload 契约见 spec.md §12.3。当前模块：`media`（11 个事件）、`transcode`（4 个）、`user`（4 个）。

---

## 2. 分发端 API（Data Plane）

基址：`http://<delivery>`（本地 `:9000`，`DELIVERY_LISTEN` 控制）。全部失败统一错误信封。

### 2.0 探活与登录

| 端点 | 鉴权 | 请求 | 成功响应 | 主要错误 |
|---|---|---|---|---|
| `GET /healthz` | 无 | — | `200 {"status":"ok","app":"delivery"}` | — |
| `GET /v1/meta` | 无 | — | `200 {app, version, commit, build_time, go_version, platform, started_at, uptime_sec, database_driver, public_base_url}`（`Cache-Control: no-store`） | — |
| `POST /v1/auth/login` | 无 | `{username, password}` | `200 {access_token, token_type:"Bearer", expires_in, kid}`（`expires_in` = `DELIVERY_JWT_TTL_SEC`，默认 86400） | `400` body 非法/为空；`401 invalid_credentials`「用户名或密码错误」（用户不存在 / 密码错 / 已禁用统一提示）；`503` 未配置 JWT 签名密钥 |

```bash
TOKEN=$(curl -s -X POST $D/v1/auth/login -H 'content-type: application/json' \
  -d '{"username":"demo","password":"<密码>"}' | python3 -c 'import sys,json;print(json.load(sys.stdin)["access_token"])')
```

JWT 为 ES256（P-256）compact JWS，header `{alg,typ,kid}`，claims `{iss,sub,iat,exp,jti,kid}`；
`sub` = 播放端用户 id；无 refresh（v1）。

#### `GET /v1/meta`：运行信息（排障用，无需鉴权）

用来确认「这个进程跑的是哪个构建、连的哪种驱动、对外基址是什么」——典型用途是区分
「容器拉了旧镜像」和「配置不对」。只输出非敏感信息：不含数据库连接串、`MASTER_KEYS`、
签名密钥或任何 env 原值。

```json
{
  "app": "delivery",
  "version": "1.2.1",
  "commit": "3f46fdb",
  "build_time": "2026-11-12T07:00:00Z",
  "go_version": "go1.26.1",
  "platform": "linux/amd64",
  "started_at": "2026-11-12T07:45:35Z",
  "uptime_sec": 92,
  "database_driver": "mysql",
  "public_base_url": "https://delivery.ovod.skirk.cn"
}
```

| 字段 | 来源 |
|---|---|
| `version` / `commit` / `build_time` | 构建期 `-ldflags -X openvod/apps/delivery/internal/version.{Version,Commit,BuildTime}`；`task build:delivery`、`task image:delivery`、CNB 流水线与 `bun scripts/dev.ts delivery` 都会注入，版本号取根 `package.json`（唯一真源） |
| 同上（覆盖） | 运行时 env `APP_VERSION` / `APP_COMMIT` 优先于注入值；EdgeOne Makers 构建器不接受 ldflags，需要精确版本时在部署环境配这两个变量（非密钥，可明文） |
| `go_version` / `platform` | 构建产物记录的工具链版本 + `GOOS/GOARCH` |
| `database_driver` / `public_base_url` | 当前生效配置（`system_settings` 优先、env 兜底；每 60s 刷新后随之变化） |

未注入时 `version=dev`、`commit=unknown`，`build_time` 省略（`go run .` / 裸 `go build`）。
与 `/healthz` 一样，本端点不进 `packages/contracts`（纯运维探针、无请求体）。

### 2.1 🆕 媒资（含自定义元数据）

统一鉴权：`Authorization: Bearer <JWT>`；缺失 / 格式错 / 验签失败 / 过期 → `401 unauthorized`「未登录或凭证无效」。

**分发策略（ADR-0022 / ADR-0025）**：三个端点都按当前用户的 `users.distribution_policy` 判定（每次请求读用户行，改策略下一个请求生效）。
列表先按 `media_types` 过滤，再按播放范围过滤，并剔除「范围内但没有任何允许产物」的项；`mode=none` 返回 `200` 空数组。
详情 / `play` 对范围外或类型不允许的媒资一律 `404`（不泄露存在性，海报 URL 一并拿不到）。

#### `GET /v1/media?limit=<n>`

`limit` 缺省 **50**，合法区间 1..200，非法或越界**静默回退 50**；仅返回 `status = 'READY'`，
排序 `COALESCE(published_at, uploaded_at, created_at) DESC, id DESC`（发布时间 → 自定义上传时间 → 入库时间）；
`cursor` 未实现（`next_cursor` 恒 `null`）。

```json
{
  "items": [
    {
      "id": "55395830",
      "title": "aXeTy1hCrd0A",
      "media_type": "VIDEO",
      "duration_ms": 252011,
      "poster_url": "https://<cdn>/cover/55395830/poster.jpg?X-Amz-…",
      "custom": {
        "category": { "id": "cmueca653000191r0p1l7vctq", "name": "HDR雷霆大闪光", "path": "音视频测试 / HDR雷霆大闪光" },
        "description": "演唱会 4K 母版",
        "tags": ["4K", "HDR"]
      }
    }
  ],
  "next_cursor": null
}
```

#### `GET /v1/media/{id}`

`200` → `{id, title, media_type, status, playable, duration_ms, poster_url, probe, subtitles[], lyrics[], custom}`；
`probe` 子字段 `{width, height, video_codec, audio_codec, audio_profile, sample_rate, channels, channel_layout, bitrate_bps}`（未探测为 `null`）；
`subtitles[]` = `{id, lang, source_format, label, is_default}`、`lyrics[]` = `{id, label, is_default}`（均仅 `READY`，不含 URL）；
`404 not_found`「媒资不存在」；非 READY 仍返回详情（`playable: false`）。

实测响应（dev，省略 `poster_url`）：

```json
{
  "id": "55395830", "title": "aXeTy1hCrd0A", "status": "READY", "playable": true,
  "duration_ms": 252011,
  "probe": { "width": 2560, "height": 1080, "video_codec": "hevc", "audio_codec": "aac", "bitrate_bps": 1026703 },
  "subtitles": [],
  "custom": { "category": { "id": "cmueca653000191r0p1l7vctq", "name": "HDR雷霆大闪光", "path": "音视频测试 / HDR雷霆大闪光" } }
}
```

#### 🆕 `custom`：自定义元数据公开白名单（spec.md §8.4 / ADR-0016）

来源：管理端写入的 `media.custom_data`（分类 / 描述 / 标签投影 + 独立自定义元数据 `custom_metadata`）。分发端**只下发白名单内的四个键**，
其余键（含内部扩展字段）一律丢弃；值为空则**该键不出现**；整体恒为对象（无内容为 `{}`，不是 `null`）。

| 键 | 类型 | 规则 |
|---|---|---|
| `category` | `{id, name, path}` | 三字段均 trim；**`id` 或 `path` 为空则整键丢弃**；`path` 为祖先路径快照（如 `电影 / 科幻`）；未设置分类时即默认分类「其他」 |
| `description` | `string` | trim 后非空才下发 |
| `tags` | `string[]` | 逐项 trim、丢弃空串、按首现顺序去重、上限 20 |
| `custom_metadata` | `Record<string,string>` | 独立自定义元数据（音视频通用）；键 trim、空键 / 非字符串值 / 超长项丢弃，按排序截断上限 50，键 ≤64 / 值 ≤512；空对象不下发 |

解析容错：列为 `NULL` / 空串 / 非法 JSON / 非对象 → `{}`，**播放链路不因元数据脏数据中断**。
实现：`apps/delivery/internal/server/custom.go`（键名与 `@openvod/shared MEDIA_CUSTOM_KEYS` / `MEDIA_CUSTOM_METADATA_KEY` 手工对齐，单测 `custom_test.go`）。

### 2.2 播放会话：`POST /v1/media/{id}/play`

| 项 | 内容 |
|---|---|
| 鉴权 | JWT（见 2.1） |
| 请求 body | **可选**（`Content-Length > 0` 才解析）：`{force_new?: bool, template_id?: string\|null}`；`template_id` 缺省/`null` = 自动选择，`""` = 显式请求旧布局产物（`proceed/{id}/`），非空必须是模板 cuid 或 `"original"`（未转码原文件，ADR-0026） |
| 成功 | `200 {sid, manifest_url, expires_at, template_id, subtitles[], lyrics[], templates[]}`；`sid` = `ps_` + 24 hex；`manifest_url` 已带 `typ=m` 签名 token 与 `tpl`；字幕 `url` 带 `typ=v` **共享 token**、歌词 `url` 带 `typ=l` **共享 token**（均不绑会话、exp 窗口对齐；携带账号 `uid`，URL 另带 `?v=<content_version>`，ADR-0009 / 0022 / 0024）；`templates[]` 见下（spec.md §11.1）；选原文件时 `template_id="original"`、`manifest_url` 指向 `/v1/media/{id}/original` 的签名地址；字幕 / 歌词被策略关闭时仍返回轨道，`url` 为空字符串 |
| 幂等 | 非 `force_new` 时先复用同用户同媒资的未过期未吊销会话 |
| 并发上限 | `concurrency_mode=unlimited` 或 `max_concurrent_sessions=0` 时不检查；否则新建会话前比对进行中会话数，超限 → `409 session_limit` |
| 失败 | `400` body 非法；`404` 媒资不存在 / 不在该用户列表范围内；`409 not_playable`（非 READY / 无任何可播放产物 / 指定模板无产物）；`403 template_not_allowed`（模板不在该用户白名单，含旧布局产物）；`409 session_limit`；`500`。**多套产物未指定 `template_id` 不再 409**（2026-10-13）：媒资级默认产物 → 全局默认模板 → `templates[]` 首项（spec.md §6.3） |

```bash
MF=$(curl -s -X POST $D/v1/media/<媒资id>/play -H "authorization: Bearer $TOKEN" -d '{}' \
  | python3 -c 'import sys,json;print(json.load(sys.stdin)["manifest_url"])')
```

#### 🆕 `templates[]`：可用模板产物列表（spec.md §11.1，2026-10-12）

「清晰度」选项 = 该媒资**实际存在且对播放端展示**的模板产物子树（`proceed/{id}/{templateId}/` ∩ `media.product_settings.visible_template_ids`，与 `template_id` 自动选择同一列举逻辑；不列「有模板但无产物」的项）。恒为数组，旧布局为 `[]`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | 模板 ID（cuid 形状）；即 `play` 请求 `template_id` 的可用取值 |
| `name` | string \| null | `transcode_templates.name` 当前名称（非任务快照）；模板行已删（历史产物）为 `null` |
| `is_default` | bool | 该媒资的有效默认产物（媒资级默认 → 全局默认模板）；至多一项 true，未指定 `template_id` 时加载的正是这一套 |

- **排序**：有效默认产物优先，其余按 `name`（`null` 排最后）再按 `id` 字典序，保证稳定；
- **自动选择 = 首项**（2026-10-13）：未指定 `template_id` 时自动播放 `templates[0]`——客户端列表里看到的第一项就是正在播的那套，切换只需回传其 `id`；
- **容错**：模板表查询失败**不致命**——全部降级 `name: null`（有效默认仍打标；播放链路不因模板表查询失败中断）；
- **隐藏产物**（2026-11-15）：显式指定不在展示白名单内的 `template_id` 仍可播放（管理端预览 / 老客户端兼容），该产物随本次响应一并返回；未指定时不出现；
- **切换**：指定 `template_id` 再次 play（复用会话）→ App 换源并保留播放进度（apps/player 参考实现）；
- **原文件**（ADR-0026）：策略 `allow_original=true` 且媒资有 `source_key` 时追加 `{id:"original", name:"原文件", is_default:false}`（选原文件时为 `true`），排在 HLS 产物之后；未转码媒资没有 HLS 产物时它是唯一项。宿主拿到 `template_id="original"` 时把 `manifest_url` 当文件地址直接播放，不要交给 HLS 播放器。

```json
{
  "sid": "ps_2f0c…", "manifest_url": "https://…/manifest/master.m3u8?t=…&tpl=cabc…",
  "expires_at": "2026-10-12T12:00:00Z", "template_id": "cabc…",
  "subtitles": [{ "id": "cxyz…", "lang": "zh-CN", "source_format": "VTT", "label": "中文", "is_default": true, "url": "https://…/subtitles/cxyz….vtt?v=1&t=…" }],
  "lyrics": [{ "id": "clyr…", "label": "逐字歌词", "is_default": true, "url": "https://…/lyrics/clyr….ttml?v=1&t=…" }],
  "templates": [
    { "id": "cabc…", "name": "原画加密", "is_default": true },
    { "id": "cdef…", "name": "720p 加密", "is_default": false }
  ]
}
```

### 2.3 播放资源（URL 签名 token）

签名 token：`b64url(JSON{ver,typ,mid,sid,exp,kid}) + "." + b64url(HMAC-SHA256)`，`ver=1`；
`typ ∈ {m 清单, s 分片, k 密钥, v 字幕, l 歌词}`（v1 中分片走 S3 预签名直出，`typ=s` 已定义未使用）。
`sid` 绑定播放会话（可吊销）；**字幕共享 token 省略 `sid`**（payload 字段整体缺失，不绑会话、
exp 窗口对齐，ADR-0009 2026-11-13 修订）。
传递：query `t` 优先，其次 header `X-Playback-Token`。

**通用失败**：缺 token / 格式非法 / kid 未知 / 验签失败 / 过期 / `typ` 不符 / `mid` 不符 →
`403 bad_token`；会话已过期或吊销 → `403 bad_token`「播放会话已过期或被吊销」；会话查询 DB 错误 → `500`；
共享 token（sid 省略）用于非字幕 / 歌词资源 → `403 bad_token`「共享 token 仅限字幕 / 歌词资源」。
`tpl` 参数（清单 / 密钥路由）：空 = 旧布局；非空须匹配 `^c[a-z0-9]{20,}$`，否则 `400 bad_request`。原文件路由单独接受 `tpl=original`。

| 端点 | 鉴权 | 响应 | 失败 |
|---|---|---|---|
| `GET /v1/media/{id}/manifest/master.m3u8?t=<m>&tpl=<可选>` | token `m` | `200` 改写后主清单文本，`Content-Type: application/vnd.apple.mpegurl; charset=utf-8`，`Cache-Control: no-store`；VARIANT 行 URI → `{PUBLIC_BASE_URL}/v1/media/{id}/manifest/<相对路径>?t=<新 m token>&tpl=…` | `404` 主清单不存在（产物已清理） |
| `GET /v1/media/{id}/manifest/*?t=<m>&tpl=<可选>` | token `m` | `200` 改写后子清单（通配段为子清单相对路径，如 `720p/index.m3u8`）；`EXT-X-KEY` URI → `/v1/media/{id}/key?t=<k token>`；**分片 URI → 对象存储预签名 GET 直出**（可经 `STORAGE_CDN_BASE_URL` 换 origin，字节不经分发端） | 路径白名单不符 → `404`（先于鉴权）；`404` 子清单不存在 |
| `GET /v1/media/{id}/key?t=<k>` | token `k` | `200` **裸 16 字节 CEK**（`application/octet-stream`，`no-store`，`Content-Length: 16`）；kid / method / iv 不下发 | `404` 该媒资无密钥；`500` MK 缺版本 / 密钥不可用 |
| `GET /v1/media/{id}/original?t=<m>&tpl=original`（ADR-0026） | token `m` | `302` 到对象存储签名 GET URL（`Cache-Control: no-store`，字节不经分发端；URL 有效期受清单 TTL 约束） | `403 bad_token`（token / 会话无效或 `tpl` 不符）；`403 template_not_allowed`（策略关闭）；`404` 原始文件不存在 |
| `GET /v1/media/{id}/subtitles/{trackId}.vtt?v=<n>&t=<v>` | token `v` | `200` WebVTT 文本（`text/vtt; charset=utf-8`）；按 DB 行内 `storage_key` 取对象；缓存策略按 token 形态：共享 token → `public, max-age=<N>`（默认 600），会话 token → `no-store`；`?v=` 必须等于当前 `content_version` | `trackId` 形状不符 → `404`（先于鉴权）；未就绪/已删除 → `404`；共享 token 缺 `?v=` 或版本不符 → `403 bad_token` |
| `GET /v1/media/{id}/lyrics/{trackId}.ttml?v=<n>&t=<l>`（ADR-0024） | token `l` | `200` TTML 原文（`application/ttml+xml; charset=utf-8`）；按 `storage_key` 取对象；缓存策略同字幕；`?v=` 必须等于当前 `content_version` | 形状不符 → `404`；未就绪/已删除 → `404`；策略关闭 → `403 lyrics_not_allowed`；共享 token 缺 `?v=` 或版本不符 → `403 bad_token` |

```bash
ffprobe "$MF" && ffmpeg -i "$MF" -c copy /tmp/out.mp4     # 真播放器视角（自动取密钥 + 本地解密）
```

---

## 3. 附录

### 3.1 状态码速查

| 码 | 含义与典型场景 |
|---|---|
| `200 / 201 / 202` | 成功；新建（上传媒资、字幕、分类、模板、用户）返回 `201`；转码入队 `202` |
| `204` | 分发端 `OPTIONS` 预检 |
| `302` | 管理端 `original` / `cover` 重定向到对象存储预签名 URL |
| `400` | 参数 / body 校验失败（zod 首条 issue 带字段路径）、ID 形状非法、上游业务校验（VTT、时间轴） |
| `401` | 管理端无会话 / 向导未完成；分发端 JWT 无效 |
| `403` | 分发端签名 token 缺失或无效（`bad_token`）；管理端设置写入 Origin 守卫；`/api/setup` 已完成 |
| `404` | 资源不存在（媒资 / 分类 / 模板 / 密钥 / 轨道 / 产物 / 任务） |
| `409` | 冲突：同级重名、环路、系统默认分类不可删、有子分类、同模板在跑、会话并发上限（`session_limit`）、媒资不可播（`not_playable`）、设置 revision 冲突 |
| `413 / 415` | 管理端设置写入：body 过大 / `Content-Type` 非 JSON |
| `501` | 管理端未实现路径；分发端预览账号未配置（`preview-play`） |
| `502 / 503` | 管理端预览不可达；分发端未配置 JWT 签名密钥 |

### 3.2 审计动作名

`media.upload` · `media.upload_abort` · `media.rename` · `media.metadata_update` 🆕 · `media.metadata_generate` · `media.delete` ·
`media.cover_upload` · `media.transcode_submit` · `media.product_delete` ·
`subtitle.create` · `subtitle.update` · `subtitle.delete` ·
`lyrics.create` · `lyrics.update` · `lyrics.replace` · `lyrics.delete` ·
`category.create` 🆕 · `category.update` 🆕 · `category.delete` 🆕 ·
`template.create` · `template.update` · `template.delete` ·
`watermark.create` 🆕 · `watermark.update` 🆕 · `watermark.image_upload` 🆕 · `watermark.delete` 🆕 ·
`hook.create` 🆕 · `hook.update` 🆕 · `hook.delete` 🆕 · `hook.test` 🆕 · `hook.retry` 🆕 · `hook.cleanup` 🆕 ·
`key.delete` · `key.rotate_mk` · `transcode.stop` · `transcode.restart` · `transcode.delete` ·
`user.create` · `user.update` · `user.delete` · `user.password_reset` · `user.revoke_sessions` ·
`settings.update` · `console.login` · `console.login_failed`

> `media.transcode_submit` 的 `detail` 含 `{job_ids, template_ids, watermark_ids}`（`watermark_ids` 为本次提交实际携带水印的任务所关联的水印模板 ID 列表，spec.md §10.7；未关联水印的模板不计入）。

### 3.3 已知差异与未实现项

| 项 | 说明 |
|---|---|
| `GET /v1/media` 的 `limit` | 实现：缺省 50 / 1..200 静默回退；契约 `PageQuery`：缺省 20 / 1..100 —— 以本文件（实现）为准 |
| `cursor` 分页 | 未实现，`next_cursor` 恒 `null`（ADR-0010 契约留待后续） |
| `typ=s`（分片 token） | 已定义但无路由签发 / 校验：分片走对象存储预签名直出 |
| 登录限频 / 严格模式 | 未实现（ADR-0010 演进项） |
| 用户级分发策略 | **已实现（2026-11-26，ADR-0022）**：`users.distribution_policy` / `concurrency_mode`、`GET /api/admin/distribution-options`、分发端列表 / 详情 / play / 清单 / 密钥 / 字幕校验与 `template_not_allowed` / `subtitle_not_allowed`，见 [delivery-policy.md](./delivery-policy.md) |
| 管理端 `GET /api/admin/media/{id}` | 实现未返回 contracts `MediaDetail` 声明里的 `subtitles` / `playable`（字幕另见 `/subtitles` 端点） |
| `SUBTITLE_CONTENT_TYPE` | `text/vtt; charset=utf-8`（`@openvod/shared`） |
| `/healthz` 之外的根路径 | 分发端走 chi 默认 404（非错误信封）；`/v1` 未注册路径返回 `404 {"error":{"code":"not_found","message":"路由不存在"}}` |
| 管理端未实现端点 | 由 `/api/admin/[...path]` 返回 `501 not_implemented`（该响应不带 `no-store` 头） |
| 管理端 catch-all 守卫 | `/api/admin/[...path]` 只校验会话（未校验向导完成标记）；已实现端点统一经 `getAdminSession`（会话 + 向导完成两者都查） |
