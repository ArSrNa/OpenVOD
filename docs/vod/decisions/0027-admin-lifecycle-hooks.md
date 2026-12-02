# ADR-0027：管理端生命周期 Hook（事件 → 自定义 Shell 脚本）

- 状态：已接受（2026-12-02 用户拍板；Q1–Q7 全部关闭，已实现）
- 日期：2026-12-02
- 关联：ADR-0005（上传直传）、ADR-0008（转码流水线）、ADR-0011（部署拓扑）、ADR-0015（系统设置边界）、ADR-0017（Worker 部署模式）、ADR-0019（Agent 提示词先例）、ADR-0020（Prisma 双方言）

## 结论

可实现。管理端新增一级菜单「事件管理」，按「转码事件 / 媒资事件」分组；新建事件支持多选触发类型、脚本、执行身份和可用变量展示；列表支持启用 / 禁用和 mock 数据测试。

2026-12-02 追加：脚本运行时可选 **Bash（默认）** 或 **Bun（Node.js / TypeScript）**；admin 镜像内置 Bun 二进制，worker 镜像自带 Bun。

Q1–Q7 已按用户拍板关闭：

- **Q1 不新增媒资字段**：不加 `media.original_filename`；`filename` 用 `media.title`，对象路径用 `source_key`。
- **Q2 执行身份由用户设置**：每个 Hook 选择 root / 容器当前用户；默认容器当前用户。
- **Q3 交付记录 + 手动重试**：每次交付落库，失败可见、可手动重试；不做自动重试 / outbox。
- **Q4 多 Hook 串行**：同一事件按 `sort_order` 串行，单个失败继续下一个；v1 不做并行。
- **Q5 脚本密钥明文存 DB**：UI 明确提示「DB 读权限 = webhook token 读权限」；v1 不做 MK 封装。
- **Q6 保证命令**：两镜像加 `curl` + `jq`，只保证 `bash` + coreutils + `curl` + `jq`。
- **Q7 静态提示词 + 保留 30 天**：不接模型；交付记录 30 天，payload 保留，仅管理员可见。

四个硬约束必须先接受：

1. **直传上传没有服务端字节级生命周期**。`upload/init` 只代表已发起并签发预签名 PUT；`upload/complete` 是前端回调，服务端 HEAD 确认对象存在；`upload/failed` 只能由前端主动上报，浏览器崩溃 / 断网时服务端补不了。
2. **原始文件名不保留**。`media` 只有 `title` 和 `source_key`；按 Q1 不加列，因此 `filename` 是展示名，不是上传时的原始文件名。
3. **Hook 是容器内任意 shell 代码**。执行身份可选 root 或容器当前用户；选 root 等于把容器 root 交给脚本作者，必须只给可信脚本用。
4. **镜像当前没有 curl / jq**。admin 运行镜像只装了 `ca-certificates` + `ffmpeg`，worker 只装了 ffmpeg / 字体 / `ca-certificates` 等基础包；用户示例里的 `curl` 现在会直接 command not found。

## 背景

需求：上传、转码等生命周期事件结束后触发用户自定义 shell 脚本；脚本可以 `curl` 一个 webhook，携带媒资 ID、文件名、对象路径等变量；管理端提供 AI 提示词，指导用户生成脚本。

现状：

- 上传直传三步在 admin：`upload/init` 建占位行 + 预签名，浏览器直传对象存储；`upload/complete` HEAD 确认并导出 `custom.json`；`upload/abort` 清理占位（`apps/admin/src/lib/media.ts`、`apps/admin/src/lib/presigned-upload.ts`）。
- 转码状态机在 worker：认领 → PROBING → DOWNLOADING → ENCODING → PACKAGING → DONE / FAILED / CANCELLED（`apps/worker/src/index.ts`、`apps/worker/src/executor.ts`）。
- admin 与 worker 是两个容器，唯一共享介质是数据库（ADR-0011）；worker 可能不在同一网络、也可能按需启停（ADR-0017）。
- delivery 是播放热路径，不参与控制面事件；P0 纪律不变：视频字节不经过函数。

因此 Hook 不能由 delivery 执行，也不能假设 admin 能回调 worker 或反过来。

## 管理端信息架构（2026-12-02 用户确认）

侧栏新增一级菜单「事件管理」，按模块分组：

```text
事件管理
├─ 转码事件（发起 / 结束 / 失败 / 取消）
├─ 媒资事件（上传 / 更新 / 元数据 / 字幕 / 歌词 / 产物 / 删除）
└─ 用户事件（创建 / 更新 / 会话吊销 / 删除）
```

「转码发起」按 **worker 认领并开始执行** 定义（`transcode.started`）；管理端提交是同步操作，调用方已经拿到 `job_id`，不单独发事件。如果之后要「已提交」通知，再加 `transcode.queued`（admin 进程执行）。

### 新建 / 编辑事件

- 名称：列表展示用。
- 触发类型：多选，只列当前模块的事件；一个 Hook 只能绑定同一模块，避免执行身份在 admin / worker 两个进程里含义不同。
- 触发脚本：textarea，等宽字体，placeholder 为 `#!/bin/bash`；保存时不执行。
- 执行身份：select「容器当前用户 / root」，默认「容器当前用户」；root 显示风险提示，执行进程不是 root 时不可用。
- 可用变量：按已选触发类型展示变量名、含义、示例；多选时取并集，并标注哪些变量只属于某个事件。
- 启用：默认开。

### 事件列表

- 按模块分组；列：名称 / 触发类型 / 执行身份 / 状态 / 最近一次交付 / 操作。
- 启用 / 禁用：开关，立即生效。
- 测试：选择该 Hook 已订阅的一个触发类型，用事件注册表里的 mock payload 执行一次；展示退出码 / stdout / stderr / 耗时；写一条 `is_test` 交付记录；执行前提示「会真实执行脚本，可能发出 webhook」。
- 编辑 / 删除：删除保留交付历史（`hook_id` 置空，`hook_name` 快照仍在）。

## 事件清单

| 模块 | 界面名称 | 事件名 | 执行进程 | 触发点 | 关键变量 |
|---|---|---|---|---|---|
| 媒资 | 上传开始 | `media.upload.started` | admin | `upload/init` 成功 | media.id / title / type、source_key、filename |
| 媒资 | 上传成功 | `media.upload.completed` | admin | `upload/complete` HEAD 命中 | 同上 + source_size |
| 媒资 | 上传失败 | `media.upload.failed` | admin | `upload/abort` 带失败原因 | 同上 + error；size 可能为空 |
| 转码 | 转码发起 | `transcode.started` | worker | worker 认领（`PROBING`） | media.*、job.id / status、template.*、attempt |
| 转码 | 转码结束 | `transcode.completed` | worker | 任务置 `DONE` 后 | 同上 + output_prefix、variants、encrypted |
| 转码 | 转码失败 | `transcode.failed` | worker | 任务置 `FAILED` 后 | 同上 + error |

- 转码终态事件的埋点必须覆盖 `claim` 内的收尾路径（租约过期后的取消请求、超过重试上限）与 `executor` 的 `DONE` / catch，不能只挂在 `runOnce` 的 catch 上；`claim` 目前对这两种收尾只返回 `null`，实现时要让它带回「刚收尾的任务」或加回调。

### 2026-12-02 追加：媒资、用户与转码取消

首版 6 个之外，以下事件同时进菜单并完成埋点；`media.upload.aborted`、`media.deleted`、`transcode.cancelled` 也从「仅 API」转为菜单可见。

| 模块 | 界面名称 | 事件名 | 执行进程 | 触发点 | 关键变量 |
|---|---|---|---|---|---|
| 媒资 | 上传取消 | `media.upload.aborted` | admin | `upload/abort` 且原因为取消 | 上传变量 + error |
| 媒资 | 媒资更新 | `media.updated` | admin | `PATCH /media/{id}` 成功 | media.*、changes |
| 媒资 | 元数据就绪 | `media.metadata.ready` | admin | ffprobe 摘要写回媒资 | media.*、duration_ms / width / height、probe_key |
| 媒资 | 字幕变更 | `media.subtitle.changed` | admin | 字幕轨道增删改 / 文本覆盖 | media.*、track.*、action、is_default、content_version |
| 媒资 | 歌词变更 | `media.lyrics.changed` | admin | 歌词轨道增删改 / 文本覆盖 | media.*、track.*、action、is_default、content_version |
| 媒资 | 产物展示变更 | `media.product_settings.updated` | admin | 保存产物展示范围 / 默认产物 | media.*、visible_template_ids、default_template_id |
| 媒资 | 产物删除 | `media.products.deleted` | admin | 删除某模板的转码产物 | media.*、template_id、objects、bytes |
| 媒资 | 媒资删除 | `media.deleted` | admin | 媒资删除成功 | 上传变量 |
| 转码 | 转码取消 | `transcode.cancelled` | worker / admin | 执行中取消由 worker 收尾；排队任务由 admin 直接置 `CANCELLED` | 转码变量 + error |
| 用户 | 用户创建 | `user.created` | admin | 播放端用户创建成功 | user.* |
| 用户 | 用户更新 | `user.updated` | admin | 展示名 / 状态 / 并发 / 策略 / 口令变更 | user.*、changes、revoked_sessions |
| 用户 | 会话吊销 | `user.sessions.revoked` | admin | 封禁、重置口令、手动吊销 | user.*、revoked_sessions |
| 用户 | 用户删除 | `user.deleted` | admin | 播放端用户删除成功 | user.*、revoked_sessions |

约束：

- 新增 `user` 模块；一个 Hook 仍只能绑定同一模块的事件。
- `transcode.cancelled` 是唯一可能跨进程执行的事件：排队任务由 admin 直接取消时，Hook 在 admin 进程执行；`ROOT` 是否可用取决于实际执行进程。事件说明里写清楚，不为此新增通道。
- payload 仍是 `version: 1`，只增字段：`changes`、`metadata`、`subtitle`、`lyrics`、`product_settings`、`product_deleted`、`user`。字幕 / 歌词只放轨道摘要，不放正文。
- `media.metadata.ready` 手动重跑会再次触发，不提供稳定去重键；`media.updated` / `user.updated` 的 `changes` 是字段名数组。
- 不新增表；`user.sessions.revoked` 在封禁、重置口令、手动吊销三条路径都会派发，`revoked_sessions = 0` 时不发。

### 上传失败怎么判定

直传的字节不经过 admin，服务端只能靠前端上报：

- `POST /api/admin/media/upload/abort` 增加可选 `reason`。
- `reason` 为 `cancelled` 或缺省 → `media.upload.aborted`；其他非空 `reason` → `media.upload.failed`，payload 的 `error` 取该原因。
- 前端在 PUT / complete 失败时把错误信息传给 abort；用户点取消时传 `cancelled`。
- abort 会删除占位行；payload 必须在删除前取快照。
- 浏览器崩溃 / 断网 / 进程被杀时不会调用 abort，所以 `media.upload.failed` 是 best-effort，服务端无法补发。

### 文件名与路径

Q1 不新增列，映射固定为：

- `OPENVOD_FILENAME` = `media.title`（默认是上传文件名去扩展名；用户可重命名，之后不再等于原文件名）。
- `OPENVOD_SOURCE_KEY` = 对象键，例如 `original/00001234.mp4`；扩展名从这里取。
- `OPENVOD_SOURCE_SIZE` = 上传成功时的对象字节数；上传开始 / 失败时可能为空。
- 不提供预签名下载 URL；需要源片的 Hook 用自己的存储凭据。

## 决策（提议）

### 1. 配置与执行位置

- 新增 `hooks` 表：一个 Hook = 名称 + 脚本 + 执行身份 + 超时 + 排序 + 启用开关。
- 新增 `hook_triggers` 表：一个 Hook 可以绑定多个事件（原型的多选），同一 Hook 的事件必须在同一模块。
- 新增 `hook_deliveries` 表：每次「事件 × Hook × 尝试」一条交付记录，保存 payload 快照、状态、退出码、stdout / stderr 尾部、耗时、执行身份、是否测试；手动重试追加新行，保留历史。
- 新增 `packages/hooks`：事件注册表、payload 构造、子进程执行、输出截断；admin 与 worker 共用。包拆两个入口：`events`（纯常量，客户端可用）与 `runner`（Node `child_process`，只许服务端导入）；Hook 编辑页不能从包根导入，否则 `child_process` 会被打进客户端 bundle。
- **在事件发生的进程里执行**：admin 处理上传 / 媒资事件；worker 处理转码事件。理由：两边都能读同一个库；worker 可能不在 admin 的网络里，也可能不常驻；不引入新通道、新轮询、新服务。
- 管理端 API：`/api/admin/hooks`（CRUD + 测试）、`/api/admin/hook-deliveries`（列表 + 手动重试），沿用现有会话守卫与 `auditAction`。
- 配置改动下一个事件即生效，不需要重启进程；读取失败只告警，不影响业务。

### 2. 脚本契约

- 脚本原文存 DB（上限 64 KiB），执行时写入临时文件：Bash 用 `bash --noprofile --norc <file>`，Bun（Node.js / TypeScript）用 `bun run <file>`；`cwd` 指向该临时目录；不用 `sh -c "<拼接字符串>"`，避免变量注入。
- 变量走两条通道，内容一致：
  - 环境变量：`OPENVOD_EVENT`、`OPENVOD_EVENT_NAME`、`OPENVOD_EVENT_ID`、`OPENVOD_DEDUPE_KEY`、`OPENVOD_OCCURRED_AT`、`OPENVOD_MEDIA_ID`、`OPENVOD_MEDIA_TITLE`、`OPENVOD_MEDIA_TYPE`、`OPENVOD_FILENAME`、`OPENVOD_SOURCE_KEY`、`OPENVOD_SOURCE_SIZE`、`OPENVOD_JOB_ID`、`OPENVOD_JOB_STATUS`、`OPENVOD_TEMPLATE_ID`、`OPENVOD_TEMPLATE_NAME`、`OPENVOD_OUTPUT_PREFIX`、`OPENVOD_ERROR`、`OPENVOD_ATTEMPT`、`OPENVOD_PAYLOAD`。
  - stdin：同一份 JSON。
- 缺失字段给空字符串，不省略环境变量，脚本里 `set -u` 不会因字段缺席直接炸。`OPENVOD_ATTEMPT` 来自任务行 `attempts`；管理端重启会把它清零，不能当作全局唯一的运行序号。
- **payload 只放对象键，不放预签名 URL / 数据库连接串 / 密钥**。预签名 URL 会过期，也会随 webhook 进入第三方日志。
- payload 带 `version: 1`，字段只增不改；示例（上传成功）：

```json
{
  "version": 1,
  "event": "media.upload.completed",
  "event_id": "evt_...",
  "dedupe_key": "media.upload.completed:00001234",
  "occurred_at": "2026-12-02T10:00:00.000Z",
  "media": { "id": "00001234", "title": "发布会", "type": "VIDEO" },
  "upload": { "filename": "发布会", "source_key": "original/00001234.mp4", "size": 12345678 }
}
```

- 退出码 0 = 成功，非 0 = 失败；超时默认 10s，可配上限 60s，超时杀整个进程组。执行结束（成功 / 失败 / 超时）删除脚本与临时目录，并清理进程组，避免残留后台进程。
- stdout / stderr 各截断 8 KiB 入库；不返回浏览器；进程日志只记 Hook id / 退出码 / 耗时，不落脚本输出。
- payload 上限 16 KiB；不放完整 probe / 元数据，只放摘要字段。
- 每个进程设全局并发上限（建议 4），超出在内存排队；进程崩溃时排队项保持 `PENDING`，由「失联」巡检兜底。
- Hook 结果不影响业务状态：转码该 DONE 还是 DONE，上传该成功还是成功；失败只记交付记录。

### 3. 执行身份（Q2 已关闭）

- `hooks.run_as`：`CURRENT`（容器当前用户，默认）/ `ROOT`。
- 一个 Hook 只能绑定同一模块的事件：媒资事件在 admin 执行，转码事件在 worker 执行；这样 `run_as` 只有一个解释。
- `ROOT` 是否可用取决于执行进程的 uid：admin 只能校验自己；worker 在运行时再校验。不可用时交付记录置 `FAILED`，`error` 写明「执行进程不是 root，无法按 root 运行」。
- UI 对 `ROOT` 显示风险提示：脚本可读写容器内所有文件和环境变量；只给可信脚本用。
- 交付记录保存本次实际使用的 `run_as` / `runtime` 快照，Hook 后续修改不改变历史。

### 4. 交付与追踪（Q3 已关闭）

- 事件发生时先查匹配的 Hook；有匹配才建 `hook_deliveries` 行（`PENDING`），payload 同时落库，然后执行并更新为 `RUNNING` / `SUCCESS` / `FAILED` / `TIMEOUT`。
- admin 用 Next `after()` 在响应发出后执行，不阻塞上传 / 删除响应。
- worker 的 `transcode.started` 与任务执行并行启动（不占 lease、不延迟转码），在 `runOnce` 返回前统一 await；`completed` / `failed` / `cancelled` 在状态落库后、先 await 该任务的 `started` Hook 再派发，避免同一任务的终态通知先于开始通知。这样 `invoked` 模式实例退出前能跑完，也不会因为 Hook 慢导致租约过期被重派。
- 跨媒资 / 跨事件不承诺全局顺序；上传的 `started` / `completed` / `failed` 是独立请求，极端情况下可能乱序，消费方按 `occurred_at` 或状态处理。
- 进程在「建完交付行、未跑完」之间崩溃，记录会停在 `PENDING` / `RUNNING`；管理端 Hook 页按读时巡检把超过 5 分钟的记录记为 `FAILED`（`error=stale`），UI 显示「已失联」，提供手动重试。不做自动重试，避免重复 webhook；重试复制原 payload，不重新查业务表（媒资可能已删除），但使用 Hook **当前**脚本；Hook 已删除或停用则只读，不能重试。
- 测试也写交付记录，`is_test=true`；默认在 admin 进程执行。转码 Hook 的生产执行在 worker，测试只验证脚本逻辑 / 网络，不代表 worker 的权限和工具环境。
- 消费方用 `OPENVOD_EVENT_ID` 去重；只有语义上重复的事件才提供稳定 `OPENVOD_DEDUPE_KEY`：`media.upload.completed:{media_id}`、`transcode.completed:{job_id}`。`transcode.started` / `failed` 可能因人工重启再次发生，每次都是新事件，不提供去重键。
- 同一事件多个 Hook 按 `sort_order` 串行，单个失败继续下一个（Q4）；最坏延迟 = Hook 数 × 超时。
- 交付记录保留 30 天（Q7），payload 保留，仅管理员可见；到期清理由管理端维护操作执行，v1 不做后台清扫任务。
- 没有匹配 Hook 的事件不落库。若需要「所有事件都有总账」，要另加事件表；Q3 已决定 v1 不做 outbox。

### 5. 安全边界

- 仅管理端会话可 CRUD Hook、测试、查看交付记录；所有写操作进 `audit_logs`，详情不记录脚本正文。当前 `AdminUser` 没有角色字段，v1 实际是「登录即可管理」；要收紧就得先加权限模型。
- 子进程环境必须清洗：只传 `PATH`、`HOME`（临时目录）、`LANG`、`TZ` 和 `OPENVOD_*`，**绝不继承 `process.env`**（`DATABASE_URL` / `MASTER_KEYS` / S3 凭据都在里面）。
- 环境清洗不是安全边界：`CURRENT` 下同 uid 仍可读对方 `/proc/<pid>/environ`、同容器文件系统；`ROOT` 下更不用说。这是「可信管理员」功能，不是多租户隔离。
- 不提供沙箱、不限制网络出口；Hook 可访问容器网络和云元数据地址。
- 脚本里的 webhook token 会明文进 DB（Q5 已决定）：DB 读权限 = token 读权限。UI 保存 / 编辑时必须显示这条提示；v1 不做 MK 封装或独立密钥字段。

### 6. AI 提示词

目标脚本形态（示例：上传成功 → webhook；脚本也可以调用 Python 或其它命令，不限定消费方式）：

```bash
#!/usr/bin/env bash
set -euo pipefail

curl --fail --silent --show-error \
  -H 'Content-Type: application/json' \
  --data "$OPENVOD_PAYLOAD" \
  "https://example.com/openvod/hook"
```

- 复用 ADR-0019 的静态提示词模式：`apps/admin/src/lib/hook-prompt.ts` 提供 `buildHookPrompt({ events, notes })`，只输出事件、变量表和 bash 骨架；不绑定 webhook，示例命令可替换为 Python / 本地工具。
- 提示词要求：用 `"$OPENVOD_..."` 取值并加引号；不硬编码密钥；退出码非 0 让系统记录失败。
- 提示词只含字段名和示例值，不含真实 webhook URL / token；一键复制，不调用模型。
- 编辑弹窗提供「生成 AI 提示词」按钮，带入当前选中的触发类型。

### 7. 镜像与运行时

- admin、worker 运行镜像都加 `curl` 与 `jq`；admin 另从官方 Bun 镜像复制二进制，worker 自带 Bun。脚本保证 `bash` + coreutils + `curl` + `jq`，Node.js 脚本保证 Bun 运行时；其他命令需自定义镜像。
- Hook 需要 shell 和 `child_process`：admin 的 Node 容器满足；EdgeOne Pages 等无 shell 的 admin 运行时明确不支持，设置页应提示。
- worker 的 `resident` / `http` / `invoked` 都支持，但 `invoked` 必须在本次 `runOnce` 内 await 完 Hook，不能在响应后留后台任务。
- Hook 依赖 admin 进程在响应后继续执行：admin 必须是常驻容器。若部署到「响应即冻结」的 serverless 平台，`after()` 不可靠，需改为同步 await。
- 转码 Hook 的测试在 admin 跑，生产在 worker 跑；两边的执行用户、工作目录、已装命令可能不同，测试结果不能完全代表生产。

### 8. 数据模型（提议）

```prisma
enum HookRunAs {
  CURRENT
  ROOT
}

enum HookRuntime {
  BASH
  BUN
}

enum HookDeliveryStatus {
  PENDING
  RUNNING
  SUCCESS
  FAILED
  TIMEOUT
}

model Hook {
  id         String      @id @default(cuid())
  name       String
  /// 脚本原文；迁移时按 log_tail 先例落 MEDIUMTEXT
  script     String
  runtime    HookRuntime @default(BASH)
  runAs      HookRunAs   @default(CURRENT) @map("run_as")
  timeoutMs  Int         @default(10000) @map("timeout_ms")
  sortOrder  Int         @default(0) @map("sort_order")
  enabled    Boolean     @default(true)
  createdBy  String?     @map("created_by")
  createdAt  DateTime    @default(now()) @map("created_at")
  updatedAt  DateTime    @updatedAt @map("updated_at")

  triggers   HookTrigger[]
  deliveries HookDelivery[]

  @@index([enabled, sortOrder])
  @@map("hooks")
}

model HookTrigger {
  id     String @id @default(cuid())
  hookId String @map("hook_id")
  event  String

  hook Hook @relation(fields: [hookId], references: [id], onDelete: Cascade)

  @@unique([hookId, event])
  @@index([event])
  @@map("hook_triggers")
}

model HookDelivery {
  id         String             @id @default(cuid())
  hookId     String?            @map("hook_id")
  /// Hook 删除后仍保留名字，交付历史可读
  hookName   String             @map("hook_name")
  event      String
  eventId    String             @map("event_id")
  dedupeKey  String?            @map("dedupe_key")
  status     HookDeliveryStatus @default(PENDING)
  payload    Json
  runAs      HookRunAs          @map("run_as")
  runtime    HookRuntime        @default(BASH)
  isTest     Boolean            @default(false) @map("is_test")
  exitCode   Int?               @map("exit_code")
  stdout     String?
  stderr     String?
  error      String?
  durationMs Int?               @map("duration_ms")
  attempt    Int                @default(1)
  createdAt  DateTime           @default(now()) @map("created_at")
  startedAt  DateTime?          @map("started_at")
  finishedAt DateTime?          @map("finished_at")

  hook Hook? @relation(fields: [hookId], references: [id], onDelete: SetNull)

  @@index([event, createdAt])
  @@index([status, createdAt])
  @@index([hookId, createdAt])
  @@index([eventId])
  @@map("hook_deliveries")
}
```

长文本列（`script` / `stdout` / `stderr`）按 `transcode_jobs.log_tail` 的先例：Prisma schema 两边都写 `String` 保持 parity，MySQL 迁移显式用 `MEDIUMTEXT` / `LONGTEXT`。

## 理由

- **事件源就地执行**：不需要新服务、新端口、新鉴权；不依赖 admin / worker 互相可达；符合「DB 是唯一事实源」的既有架构。
- **多事件绑定**：一个脚本可以同时订阅「上传开始 / 成功 / 失败」，不用复制三份；`hook_triggers` 按事件查 Hook，索引直接。
- **执行身份可选**：用户明确要求 root / 当前用户二选一；默认当前用户，root 只给可信脚本。
- **不改业务状态机**：Hook 是旁路，失败不回滚转码 / 上传；不会把通知系统的故障变成媒资故障。
- **环境变量 + stdin JSON**：对 shell 最直接，AI 生成 curl 也最稳定；不拼模板就不会有变量注入。
- **交付记录落库**：满足「可追踪」，失败可见、可手动重试；测试也留记录。
- **静态提示词**：与 ADR-0019 一致，不引入模型依赖，不把密钥带进提示词。

## 后果

- 新增 `packages/hooks`、三张表、admin「事件管理」页面（模块分组 / 新建 / 列表 / 测试 / 交付记录 / 提示词）、admin 3 处事件埋点（上传开始 / 成功 / 失败）、worker 3 处事件埋点（转码发起 / 结束 / 失败，含 `claim` 收尾路径）。admin `next.config.ts` 的 `transpilePackages` 要加 `@openvod/hooks`。
- `upload/abort` 的请求体增加可选 `reason`，前端 `presigned-upload.ts` 在失败 / 取消时分别上报；旧客户端不带 reason 仍按「取消」处理。
- admin / worker 镜像体积增加（curl + jq；admin 另加 Bun 二进制，约 100 MB）；Hook 执行占用进程资源，最坏延迟受超时上限约束。
- admin 用 `after()` 执行时，进程崩溃可能留下 `PENDING` 记录；UI 必须显示「失联」并可重试。
- 转码终态 Hook 在 `DONE` / `FAILED` 落库后执行；Hook 慢不改变任务状态，但会延后 worker 处理下一个任务。
- 脚本明文存 DB，webhook token 可能跟着进备份；Q5 已决定 v1 接受这个边界，部署方需知悉「DB 读权限 = token 读权限」。
- 没有匹配 Hook 的事件不落库；全量事件审计需要额外事件表。

## 备选方案

- **admin 统一执行**（worker 回调 admin / admin 轮询 DB）：多一条跨服务通道，admin 成为单点，serverless 数据库还会被轮询拖住；否决。
- **独立 Hook Runner 容器**：隔离最好，但新增部署单元、队列和唤醒机制，v1 过重；留作后续演进。
- **只用 `system_settings` 存脚本**：无法保存多 Hook、多事件绑定、交付历史；否决。
- **模板字符串替换**（`{{media_id}}`）：注入和转义复杂，shell 里还要再引号；否决。
- **自动重试 / outbox**：Q3 已决定 v1 不做；如后续要求 at-least-once，再加 `hook_events` 表 + 清扫器。

## 已关闭问题

| # | 问题 | 决议（2026-12-02） |
|---|---|---|
| Q1 | 是否新增原始文件名字段 / 路径变量怎么给 | **不新增媒资字段**。`filename` = `media.title`；对象路径 = `source_key`；不提供预签名下载 URL。原始文件名不保留。 |
| Q2 | Hook 以什么身份运行 | **由用户设置**。每个 Hook 选择 `CURRENT`（容器当前用户，默认）/ `ROOT`；root 是否可用由执行进程决定，不可用时交付失败并写明原因。 |
| Q3 | 投递保证 | **交付记录 + 手动重试**。每次交付落库；崩溃留下的 `PENDING` / `RUNNING` 显示为「已失联」，可手动重试；不自动重试，不做 outbox。 |
| Q4 | 多 Hook 的顺序与并发 | **串行**。同一事件按 `sort_order` 串行，单个失败继续下一个；v1 不做并行。 |
| Q5 | 脚本里的密钥怎么存 | **明文存 DB**。UI 明确提示「DB 读权限 = webhook token 读权限」；v1 不做 MK 封装或独立密钥字段。 |
| Q6 | 保证哪些命令 | **`bash` + coreutils + `curl` + `jq`**。两镜像加装；其他命令需自定义镜像；无 shell 的 admin 运行时明确不支持。 |
| Q7 | AI 提示词与交付记录保留 | **静态提示词**，不接模型；交付记录保留 30 天，payload 保留，仅管理员可见。 |

无待决问题。
