# CODEBUDDY.md
This file provides guidance to CodeBuddy when working with code in this repository.

## 分支红线（所有 Agent 必须遵守，最高优先级）

- 任何代码改动一律基于 `demo`：先从 `demo` 新建分支，再提交，最后向 `demo` 开 PR。
- 禁止直接提交到 `main`；禁止向 `main` 开 PR。平台已配置拦截，会被拒绝。
- 当前在 `main` 上且有未提交改动：先 `git switch -c <分支名> demo` 把改动带过去，不得在 `main` 上 commit。
- 不得用 `--no-verify`、强推、改保护规则绕过拦截；被拦截时停下来告知用户。
- 动 `main` 只能由人工执行。

## 沟通约束（所有 Agent 必须遵守）

用户的要求：**说人话**。适用于回复、文档、提交信息、PR 描述与注释。

- 先给结论，再给理由；一句话能说清就不写三句。
- 不铺垫背景、不复述问题、不预告"接下来我会……"、不在结尾加"希望对你有帮助"。
- 不用黑话和 AI 腔：赋能 / 闭环 / 抓手 / 心智 / 拉通 / 对齐颗粒度 / 打法 / 组合拳 / 护城河 / 降维打击 / 让我们 / 值得注意的是 / 综上所述 / 总而言之；也不堆"完美、极致、颠覆、革命性"这类没有信息的形容词。
- 不靠对仗句式凑字数（"不是 A，而是 B"、"不仅 A，而且 B"反复出现就是套路）。
- 不确定就直说不确定，并给出验证方式；不编造事实、数字、路径、接口或测试结果。
- 术语、命令、路径、字段名、ADR 编号照原样写；技术表达要精确，通俗不等于含糊。
- **描述性信息（界面帮助文本、提示、说明、文档段落）先筛选再写**：只留用户要做的动作，以及会直接导致失败的硬限制（必填、取值范围、冲突、不可逆后果、必须和对方系统对齐的取值）。功能是什么、内部怎么实现一概不写，用户不需要科普。一句话说得清就别写两句；"就是用来……的""支持……""通过……实现"这类句式直接删。
- **最强约束（最终约束，任何 Agent 不得逾越）**：用户可见的任何文字——帮助文本、提示、说明、空状态、报错——都不得出现技术性注释与实现细节：存储位置、缓存、接口、数据库、算法，以及生效范围（"只存在当前浏览器""换设备要重新选""下次登录失效"之类）一律不出现。不允许以"帮用户理解"为由加回来；违反即返工。

## 项目概况

OpenVOD：自建云点播系统（媒资 → 转码加密 → 元数据 / 字幕 → 鉴权分发播放）。Bun workspaces monorepo，双语言双端架构，部署目标为腾讯云 EdgeOne Pages / SCF（Docker），保留自托管 Compose 退路。

本仓库是 **ADR 驱动**开发：`docs/vod/decisions/0001~0019` 是权威决策源，代码注释普遍以 `ADR-xxxx` 引用；改动设计前先读对应 ADR，决策变化时同步更新 ADR。排错先查 `docs/vod/dev-workflow.md §8`（`Module not found: '../generated/sqlite'`、`P2021`、`P3014`、CDN 陈旧缓存等高频坑均有条目）。

## 常用命令

工具链要求：Bun ≥1.4、Go 1.26、Node 22+、ffmpeg/ffprobe、Task（可选，无 Task 时直接看 `Taskfile.yml` 里的原始命令）；云原生开发镜像 `.ide/Dockerfile` 已内置全部工具。

| 命令 | 说明 |
|---|---|
| `bun i` | 安装 workspace 依赖 |
| `sh scripts/gen-env.sh` | 生成根 `.env`（`--force` 覆盖、`--check` 校验、`--stdout` 预览）。`.env` 不入库，真源是 CNB 密钥仓库；开发容器会把变量写进 `~/.bashrc` |
| `task db:generate` | 生成 mysql + sqlite 两份 Prisma 客户端。缺任一份 Next 打包即报 `Module not found`，改 schema 后必须重跑 |
| `task db:push` | SQLite 开发库建表（`DB_PROVIDER=sqlite`） |
| `task db:migrate` | 生产 MySQL 迁移（`prisma migrate deploy`）；空库 baseline 四步流程见 dev-workflow §4.3 |
| `task db:parity` | 校验两份 Prisma schema 的 enum/model 段逐字一致（CI 门禁） |
| `bun scripts/dev.ts <服务>` | **启动前自动同步数据库**：schema 文件变了就重生成 mysql + sqlite 两份客户端，再按 `DB_PROVIDER` 同步结构（sqlite `db push` / mysql `migrate deploy`），失败即中止启动；`--no-db-sync` 跳过 |
| `task contracts` | zod → JSON Schema → Go struct（quicktype）。生成物**必须入库**，CI 用 `bun run check:contracts-go` diff 门禁 |
| `task vectors` | 生成 TS/Go 加密互通测试向量；未生成时两端互通测试会 skip |
| `bun scripts/dev.ts` | 开发启动器（TS，取代旧 `./start*.sh`）：交互式勾选服务（admin / delivery / worker）与运行方式（前台调试 / 后台常驻），端口跟随 env 文件的 `ADMIN_PORT` / `DELIVERY_LISTEN`（默认根 `.env`，`--env-file <路径>` 可指定替代文件，指定后不读根 `.env`） |
| `bun scripts/dev.ts all --background` | 后台一键启动全部（等价旧 `./start.sh`），含 **worker（转码队列消费者，必须一起跑）**；子命令 `stop` / `status` / `logs <服务>`；pid 与日志在 `.run/`（worker 无端口，用 pid 判定存活，`setsid` 独立进程组整组收） |
| `bun scripts/dev.ts admin` | 前台管理端调试。**会自动一并启动 Worker**（后台，日志 `.run/worker.log`），退出时一并收掉；已在跑则沿用不动它 |
| `bun scripts/dev.ts delivery` | 前台分发端调试（自动增量 `go build` 到 `.run/delivery`，`task dev:delivery` 同源） |
| `bun scripts/dev.ts worker` | 前台单跑转码 Worker（观察认领 / 转码日志用） |
| `task dev:worker` | 转码 Worker（Bun `--watch`，需 ffmpeg/ffprobe，缺失直接退出） |
| `sh scripts/compose-infra.sh up` | **本地体验底座**（MySQL + RustFS 容器，编排 `docker-compose.infra.yml`，项目名 `openvod-infra`，与根编排互不影响）：up 自动生成凭据 `.run/infra.env`、等 mysql 健康、建分发端受限账号 `openvod_ro`（ADR-0011）；另有 `down` / `reset`（删卷清数据）/ `ps` / `logs` / `init-env`（生成 `.env.trial`，**不动根 .env**）/ `env`（打印连接串）/ `url`。三端启动用 `bun scripts/dev.ts --env-file .env.trial ...`。**用户说「启动一个体验环境」时，按 `docs/vod/trial-env.md` 的 Runbook 执行** |
| `task test` | `bun test` + `go -C apps/delivery test ./...` |
| `bun test packages/crypto/test/interop.test.ts` | 运行单个 TS 测试文件；`bun test -t "用例名"` 按名称过滤 |
| `go -C apps/delivery test ./internal/token -run TestTokenVerify -v` | 运行单个 Go 测试 |
| `task build:admin` | 管理端生产构建（前置 `task db:generate`） |
| `task build:delivery` | 分发端静态二进制 → `apps/delivery/bin/delivery` |
| `task image:delivery` | 分发端镜像；SCF 仅 x86，必须显式 `--platform linux/amd64` |
| `task image:admin` / `task image:worker` | 管理端 / Worker 镜像；构建上下文是**仓库根**（workspace 包 + Prisma 生成物在镜像内重建） |
| `task edgeone:prepare` | 生成 `.run/edgeone-delivery/` 独立暂存项目；Go 模块与共享源码放根目录，`cloud-functions/` 仅入口 |
| `task build:edgeone` | 生成暂存项目、交叉编译、固定 `edgeone@1.6.41` 构建，并校验 Chi 根 catch-all 与 Linux amd64 ELF；发布上传此 `.edgeone` 产物 |
| `bun apps/admin/scripts/create-admin.ts <email> <password≥8位> [名称]` | 创建本地管理员账号，要求目标库已建表 |
| `bun run --cwd packages/db studio` | Prisma Studio 查看数据 |
| `cd apps/delivery && golangci-lint run` | Go 静态检查（开发镜像已含，无 Task 封装） |

测试前置：先 `task vectors`，否则 crypto 互通与 Go token 测试均以 fixture 缺失跳过。

## 架构

### 组件与播放链路

```
播放端 App ──JWT──▶ apps/delivery（Go 1.26 + Chi，:9000）   热路径 / Data Plane
管理台    ──Cookie▶ apps/admin（Next.js 全栈，:8787）        控制面 / Control Plane
                    ├─ apps/worker（Bun 常驻）ffmpeg/ffprobe 转码（默认，ADR-0008/0017）
                    └─ admin 本地执行器（ADR-0029，transcode_executor=admin，单实例串行，与 Worker 二选一）
共享：MySQL(TDSQL-C)/SQLite + 对象存储（仅 S3 兼容：COS/MinIO，ADR-0005 2026-09-22 修订移除 local 驱动）；执行器公共包 packages/transcode-runner
```

核心播放流程（ADR-0006，全系统最重要）：App `POST /v1/auth/login` 取 ES256 JWT → `POST /v1/media/{id}/play` 创建可吊销 `playback_sessions` 并返回签名主清单 URL → delivery 从存储读原始 m3u8 做行级改写，将分片 / 密钥 / 字幕 URL 全部注入签名 token → 分片经 S3 预签名直出（COS 私有桶；可配 `STORAGE_CDN_BASE_URL` 加速域名；ADR-0019：签名形态管理端可配——`s3_presign` 默认 / `cdn_url_auth`（CDN 私有回源 + EO Token 鉴权 A/B/C/D/V 全内置）/ `custom`），**视频字节永远不经过函数** → 播放器调 key 接口取 16B CEK 本地解密。

关键原因：Safari 原生 HLS 的分片与密钥请求无法自定义请求头，因此播放资源的鉴权**必须**全部走 URL query 签名 token（`typ=m 清单 / s 分片 / k 密钥 / v 字幕`），JWT 只用于 login / media / play 业务 API。m3u8 与 key 响应必须 `Cache-Control: no-store`（P0 纪律，CI 门禁 `assert-unsigned-403` / `assert-no-store`）。

### 契约与双语言互通（防漂移）

- `packages/contracts/src/index.ts` 的 zod schema 是 API DTO 唯一真相源；`task contracts` 经 JSON Schema → quicktype 生成 Go struct 到 `apps/delivery/internal/contracts/`，生成物入库 + CI diff 门禁是唯一防漂移手段。
- URL 签名 token、MK 封装（AES-256-GCM）在 TS（`packages/crypto`）与 Go（`apps/delivery/internal/token`）各有一份实现（`packages/crypto` 的 `typea.ts` / `edgeone.ts` 为资产 URL 鉴权算法，ADR-0019 起已接入 `cdn_url_auth` 链路、A/B/C/D/V 全内置），靠 `packages/crypto/fixtures/` 共享向量（`crypto-v1.json` / `url-sign-v1.json` / `url-sign-eo-methods-v1.json`）保证互通；改任一侧必须重跑 `task vectors` 与两端测试。
- `packages/shared` 存放错误码、token 类型、存储键布局、TTL 默认值等跨端常量（Go 侧无生成，手工对齐）。

### 数据层

- Prisma 是 schema 唯一真相源：`packages/db/prisma/mysql/schema.mysql.prisma` 与 `packages/db/prisma/sqlite/schema.sqlite.prisma` 的 enum/model 段必须逐字一致。MySQL 为生产准绳（迁移仅由 `packages/db` 执行，必须 expand-contract 向后兼容）；SQLite 仅限本地开发与单机同卷自托管（`db push`），跨机器 / 云函数部署必须 MySQL。
- `packages/db/src/index.ts` 静态导入两份生成客户端、按 `DB_PROVIDER` 实例化其一——这是两份客户端缺一不可的根因。
- 媒资分类为独立表 `media_categories`（**无限层级**邻接表，`media.category_id` 外键 `SetNull`，删除分类只把媒资迁入默认分类、不删媒资）；**系统默认分类「其他」**（`is_system`，未设置分类的媒资默认归入：上传即落库 / 留空 =「其他」/ 读取空值回退 / 不可删除）；「分类 / 描述 / 标签」构成 v1 **自定义元数据**：投影进 `media.custom_data`（稀疏，含分类 name/path 快照）+ 导出 `metadata/{id}/custom.json`，分发端 `custom` 按公开白名单下发（ADR-0016 / spec.md §8）。
- Prisma 锁 **7.10.1**（ADR-0020）：客户端必须带 driver adapter（MySQL `@prisma/adapter-mariadb`、SQLite `@prisma/adapter-libsql`）；SQLite 的 DateTime 固定 `unixepoch-ms`、`file:` 相对路径以 `packages/db/prisma` 为基准，自建客户端走 `createSQLiteAdapter()`。
- Go 侧不用 Prisma：`database/sql + sqlx` 只读读模型 + 播放会话写入，靠集成测试对齐表结构。分发端双驱动（ADR-0011 2026-10-17 修订）：三端共用 `DATABASE_URL`，scheme 决定 MySQL / SQLite（`modernc.org/sqlite` 纯 Go）；SQLite 的 DateTime 是整数毫秒、Boolean 是 0/1，由 `store.Time` + 方言化参数绑定对齐。
- 任务队列不引入 Redis：MySQL `FOR UPDATE SKIP LOCKED` / SQLite CAS 认领，带 `lease_until` 崩溃重派（ADR-0004/0008）。
- 水印模板为独立表 `watermark_templates`（图片 / 文字两类，图片资产落 `watermark/{模板id}.{ext}` 第五分区）；`transcode_templates.watermark_id` 可空外键（`SetNull`，应用层引用检查在前）。水印**只经任务快照**进 Worker（`template_snapshot.watermark`），模板 / 图片变更不影响已入队任务；`keep_original`（`-c copy`）与水印互斥（模板保存 + 任务发起两层校验）。烧录由 `packages/transcode/src/watermark.ts` 的纯函数编译为 ffmpeg 滤镜链（ADR-0018 / spec.md §10）。

### 两套鉴权体系（勿混用）

- 播放端 `users`：管理端维护、bcrypt 哈希；由 **delivery** 签发 ES256 JWT（私钥存 `signing_keys` 且以 MK 封装），默认 TTL 24h，v1 无 refresh。
- 管理端 `admin_users`：better-auth（`genericOAuth` OIDC + 本地邮箱密码双轨），httpOnly Cookie 承载 DB 会话（可吊销）；配置在 `apps/admin/src/lib/auth.ts`，Prisma adapter 复用 `packages/db`。

### 密钥分层（ADR-0006）

```
MK（环境变量 MASTER_KEYS="版本:64位hex"，可轮换）
 ├─wrap→ CEK（16B AES-128，每媒资随机）→ 加密 HLS 分片
 ├─wrap→ JWT ES256 私钥（入 signing_keys）
```
明文 CEK 只存在于转码瞬间与密钥接口响应瞬间；轮换与吊销语义（MK 重封装免重转码、会话吊销 ≤60s 收敛、双 kid 宽限）见 ADR-0006 §6。

### 部署形态与硬约束（ADR-0003 / 0011）

- delivery 同一份 Go 业务代码的两个同级目标：EdgeOne Makers Cloud Functions（Go 1.26）或 SCF 容器；无内网依赖，数据库必须公网可达 + 强制 TLS。装配逻辑单点维护在 `apps/delivery/app`：`apps/delivery/main.go` 调用 `Run()`，`cloud-functions/index.go` 调用 `RunEdgeOne()`（适配运行配置及平台响应头，入口必须为 `index.go`），两者共用内部装配。部署细则见 `docs/vod/deploy-delivery.md`。
- EdgeOne 发布先 `task build:edgeone`，再使用 `bun --no-env-file scripts/edgeone.ts deploy` 上传已检查的 `.edgeone` 产物到 `openvod-delivery` 的生产环境（Token 由密钥注入），最后 `bun --no-env-file scripts/check-delivery-deployment.ts <分发域名>` 验收。**不要把共享源码复制进 `cloud-functions/`**：CLI 递归扫描会把 `internal/server/server.go` 识别成入口，生成 `/server` 前缀而使 `/v1/...` 404；模块与源码副本应放暂存项目根。2026-09-22 修订详见 ADR-0003。
- EdgeOne Go 上传产物实测未收到控制台引导变量：发布脚本显式读取 Makers Production，仅把 `DATABASE_URL` / `MASTER_KEYS` 写入私有函数包配置（该项目 env 与 admin 隔离，`DATABASE_URL` 用受限账号），入口由 `app.LoadEdgeOneEnvironment()` 补齐缺失变量并固定 `:9000`。该敏感文件禁止进入静态 assets、源码、日志或公开归档，发布后清理本地副本；SCF 仍直接读取进程环境。详见 ADR-0003。
- 部署冒烟先等待健康接口就绪（总窗口 120s、单次 30s），随后顺序验证六项路由。EdgeOne 专用响应适配必须在提交响应前写入 Makers 状态头，防止业务 401/403 被平台替换为 HTML 500；持续故障仍让门禁失败。
- admin 为一个 Node 22 容器（`next build` + `next start`，UI/API 同源无 CORS）；worker 为 Bun 常驻容器。ADR-0029 新增 `transcode_executor=admin`：admin 常驻容器可单实例串行执行转码，与 Worker 二选一，任务目录 `ADMIN_JOBS_ROOT`，公共执行器在 `packages/transcode-runner`；任务设置页「转码推送模式 → 本机转码」会写入该开关。
- P0 硬约束：转码禁止上任何函数；分片字节不经过函数；所有响应体 ≤6MB；SCF 镜像仅 x86。
- 两应用共享一库一桶但独立发版；**MySQL 生产** delivery 必须用受限 DB 账号（约定表只读 + `playback_sessions` 读写），绝不能共用管理端全权账号（单机 SQLite 同一文件即同一信任域，无法分权）；存储键前缀即隔离（`original/` 仅管理端写，布局见 `docs/vod/spec.md §1`）。

### 当前实现状态（scaffold 骨架）

- `apps/delivery` 播放链路（M3）已实现：`internal/{config,contracts,server,token,auth,blob,mk,playback,store}` 与装配包 `app`——login（bcrypt + ES256 JWT）、media 列表/详情、play（会话幂等 / 并发上限）、主 + 子清单改写、`/key`、分片 S3 预签名直出、字幕下发（`play` 附 typ=v 签名 URL；`.vtt` 按 `storage_key` 代理输出 `no-store`，spec.md §7.5）、`custom` 自定义元数据公开白名单（`internal/server/custom.go`：分类 / 描述 / 标签，spec.md §8.4）。未覆盖项见 `docs/vod/spec.md §6.6`。
- `apps/worker/src/index.ts` 的转码执行链已实现（ADR-0008：认领 → ffprobe → **拉取源片到任务临时目录**（`source-download.ts`，状态 `DOWNLOADING` + `progress`）→ key_info → 转码（本地文件输入）→ 上传 → 写 `hls_keys`）；**水印烧录已实现**（ADR-0018 / spec.md §10.4：读 `template_snapshot.watermark` → 图片型按 `image_key` 预签名取图 → `packages/transcode` 编译滤镜链，逐档挂在 scale 之后、编码切片之前；启动自检水印字体）。
- 生命周期 Hook 已实现（ADR-0027 / spec.md §12）：`packages/hooks` 分 `events`（事件注册表 / payload / 变量，客户端可用）与 `runner`（Bash / Bun 子进程、环境清洗、输出截断、并发上限、失联巡检、测试 / 手动重试）；管理端「事件管理」页 + `/api/admin/hooks`、`/api/admin/hook-deliveries`（脚本编辑器为自托管 Monaco，静态资源 `/monaco/vs`）；admin 上传三步 / 媒资更新 / 元数据 / 字幕 / 歌词 / 产物 / 删除、播放端用户 CRUD / 会话吊销、worker 转码认领 / DONE / FAILED / CANCELLED 均已埋点（含 `claim` 收尾路径与 admin 取消排队任务）；`upload/abort` 支持 `reason` 区分取消 / 失败；admin / worker 镜像含 `curl` + `jq`，admin 另带 Bun 运行时。
- `apps/admin` 的 `/api/auth/*`（better-auth）、`/healthz`、`/api/setup`（含 `POST /api/setup/database` 建表日志 SSE）、登录页与建号脚本可用；数据库结构在首次打开管理端（`/setup`）时自动同步（ADR-0028：空库建表、已有库应用待迁移，页面展示日志，失败可重试），空库不再需要先手工跑迁移；`/api/admin/*` 业务端点按里程碑逐条落地——已实现：媒资（上传 / 列表 / 详情 / 重命名 + **自定义元数据字段更新**（描述 / 标签 / 分类）/ 删除 / 预览 / 封面 / 元数据 / 产物 / 转码发起）、`/api/admin/categories`（分类 CRUD，无限层级，spec.md §8）、`/api/admin/templates`（含可选 `watermark_id` 关联 + 两层校验）、`/api/admin/watermarks`（水印模板 CRUD + 图片上传 / 预览 + `referenced_by` + 删除 409，spec.md §10）、`/api/admin/keys`（含 MK 轮换）、`/api/admin/jobs`（列表 + SSE + 停止 / 重启 / 批量删除非进行中任务）、`/api/admin/stats`、`/api/admin/users`（播放端用户 CRUD + 重置口令 + 吊销会话，spec.md §2.1.1）、`/api/admin/media/{id}/subtitles`（字幕轨道 CRUD + 覆盖文本，spec.md §7）；其余路径仍由 `/api/admin/[...path]` 会话守卫后返回 501。

## 仓库约定

- **生成物入库规则**：`packages/contracts/jsonschema/` 与 `apps/delivery/internal/contracts/` 必须提交；`packages/db/generated/`、`.env`、`.run/`、`packages/db/prisma/*.db` 已忽略。改契约不提交生成物 = CI 失败。
- **版本号唯一真源**：全仓库版本号只认**根 `package.json` 的 `version`**，发版只改它（CNB `auto_tag` 读的也是它）。`apps/*` / `packages/*` 的 `package.json` **一律不声明 `version`**——历史包袱：admin 曾 `import pkg from "../../package.json"` 取本包版本，于是 UI 显示 0.1.0 而发版 tag 是 0.2.0，同一仓库两个版本号。管理端展示只经 `apps/admin/src/lib/version.ts` 的 `APP_VERSION`（**服务端**读取后以 prop 下传客户端组件，避免整份 JSON 进客户端 bundle）；新增展示点一律复用该常量，**不得再读任何 `package.json`**。静态守卫 `apps/admin/test/version-source.test.ts` 随 `bun test` 执行，违规即失败。
- 提交规范 conventional commits；v1 不引入 changesets（ADR-0001）。
- 文档索引：`docs/vod/README.md`（架构图 + ADR 索引 + 术语表）、`intent.md`（目标 / 非目标 / 验收里程碑）、`api.md`（**HTTP API 参考**：管理端 + 分发端全部端点与错误码）、`open-questions.md`（specification 前待关闭项）、`dev-workflow.md`（启动 / 数据库 / 建号 / 排错）、`trial-env.md`（**「启动一个体验环境」Runbook**：MySQL + RustFS 底座 + 三端起全的固定流程）。
