# ADR-0029：管理端本地转码执行模式

- 状态：已接受（2026-12-08，用户决策）
- 日期：2026-12-08
- 关联：ADR-0008（转码流水线）、ADR-0011（部署拓扑）、ADR-0015（env / 系统设置边界）、ADR-0017（Worker 部署模式）、ADR-0018（水印字体）、ADR-0027（生命周期 Hook）

## 背景

`apps/admin/Dockerfile` 的 runtime 阶段已经安装 `ffmpeg`（含 `ffprobe`），管理端进程内已在用它做元数据探测、封面提取和水印图尺寸探测。小部署里为了跑转码还要单独起一个 Worker 容器，运维成本高。

现有执行器的 DB、密钥、存储、ffmpeg 调用都以依赖注入组织，可以复用；但执行器代码放在 `apps/worker/src`，并且上传产物处用了 `Bun.file()`，管理端跑在 Node 22 下不能直接用。

## 决策

### 1. 新增执行方开关

新增系统设置 `transcode_executor`（env `TRANSCODE_EXECUTOR`，默认 `worker`），取值：

| 值 | 含义 |
|---|---|
| `worker` | 现状：管理端入队 + 通知 Worker 认领执行（默认） |
| `admin` | 管理端进程在后台串行认领并执行 `transcode_jobs`，不依赖 Worker |

解析顺序沿用 ADR-0015：DB（`system_settings`）> env > 默认。管理端「任务设置」里把它和 `worker_mode` 合成一个下拉展示，文案为「转码推送模式」：

| 页面选项 | 写入的设置 |
|---|---|
| 常驻轮询 / HTTP 唤醒 / 异步函数 | `transcode_executor=worker` + `worker_mode=<对应值>` |
| 本机转码 | `transcode_executor=admin`，`worker_mode` 保持原值 |
| 回退环境变量或默认值 | 清除这两个 DB 覆盖 |

页面只暴露 `transcode_mode` 这个复合键；`settings-editor` 负责展开 / derive，底层两个键仍可在 env 里单独配置。`worker` 模式行为完全不变。

`admin` 模式下 `notifyWorkerWake` 直接跳过，避免发无意义的 `/wake`。

### 2. 单一执行方、单实例、串行

`admin` 与 `worker` 二选一，不能同时运行。两边同时消费队列时，同一媒资的不同模板任务可能各自生成 CEK，后落库的一把覆盖前一把，先产出的密文永久不可解（ADR-0006 §4.2）。Worker v1 的单实例约束同理。

`admin` 模式只支持单个 admin 实例，进程内串行认领执行。不做分布式执行锁，不做横向扩展；需要并发转码时切回 `worker` 模式并按既有部署约束扩容。

### 3. 执行器抽成共享包

新建 `@openvod/transcode-runner`，收拢当前 `apps/worker/src` 下的执行器与配套读写模块：

- `executor` / `job-store` / `media-store` / `media-key-store` / `media-keys` / `key-files`
- `source-download` / `source-fetch` / `job-log`
- `runner`：认领 → 执行 → 状态收尾 → Hook 派发的公共循环

`apps/worker/src` 下原文件改为对共享包的再导出，现有路径与测试不变。执行器里的 `Bun.file()` 改为 `node:fs/promises` 的 `readFile()`，Bun / Node 都能跑。

Hook 派发（`transcode.started` / `completed` / `failed` / `cancelled`）放进共享 `runner`，由实际执行方负责，保证两种模式事件一致（ADR-0027）。管理端直接取消排队任务仍由 admin 派发 `transcode.cancelled`，这条路径不变。

### 4. 管理端启动与资源

- 后台循环在 `instrumentation.ts` 的 Node 运行时启动，构建期不启动；`worker` 模式什么都不做。
- 开关是运行时可改的 `system_settings`，进程启动时是 worker 不代表一直是 worker。`syncAdminTranscodeRunner()` 把循环对齐到当前开关：切到 `admin` 立即拉起，切回 `worker` 立即停；任务发起 / 重启 / CEK 轮换（`notifyWorkerWake`）和「任务设置」保存都会调用它。循环内部每轮也读一次开关，绕过页面直接改 env / 库也会自停。`start` 幂等且自检期间可被 `stop` 作废，重启前等上一轮循环收尾，保证进程内始终单实例串行。
- 任务临时目录用 `ADMIN_JOBS_ROOT`（缺省沿用 `os.tmpdir()/openvod-jobs`），compose 已给 admin 挂 `.run/admin-jobs`，必须放得下「源片 + 全档产物 + 加密重写」峰值。
- 取源首版沿用存储签名 URL（`storage.presignGet`），不做 Worker 的 `s3_endpoint_internal` 多通路测速；网络慢时任务更慢，但该路径已在生产验证过。
- admin 镜像从临时 stage 只复制三个水印字体文件（`NotoSansCJK-Regular.ttc` / `NotoSansCJK-Bold.ttc` / `NotoSerifCJK-Regular.ttc`），不安装整包 `fonts-noto-cjk`；缺字体时文字水印会静默回退并渲染成豆腐块，启动自检告警。

### 5. 边界

- 只适用于**常驻容器**形态的 admin。请求-响应型函数上跑转码仍被 ADR-0008 / ADR-0017 永久禁止。
- 管理台 UI、API、任务状态机、产物布局、契约、分发端均不变。
- `worker` 模式仍是默认和推荐形态；`admin` 模式是小部署的简化选项。

## 理由

- 复用同一套任务表和执行器，避免两份转码逻辑漂移；Hook、日志、取消、重试语义自动一致。
- 用部署开关而不是按任务选择执行方，避免同一媒资的加密任务被两个执行体并发处理。
- 只复制三个字体文件，admin 镜像约增加 65 MB 未压缩体积；整包安装约增加 90 MB。

## 备选（否决 / 搁置）

- **在 `POST /api/admin/media/{id}/transcode` 请求里直接转码**：长任务占住响应，serverless 平台会冻结实例，且用户点一次按钮等一小时 —— 否决。
- **admin 与 worker 同时跑，靠 CAS 抢任务**：CAS 只防同一个任务重复认领，防不住同媒资不同模板的 CEK 竞争 —— 否决。
- **把执行器代码复制进 admin**：两处改 ffmpeg 参数、密钥落地、Hook 必然漂移 —— 否决。
- **admin 镜像装整包 `fonts-noto-cjk`**：多带 JP/KR/TC/Mono、Serif Bold 等用不到的字体，镜像多约 25 MB —— 不采用。

## 后果与风险

- 管理端转码与 API 共用 CPU / 内存 / 磁盘，长任务会拉高管理台响应延迟；生产大流量仍需独立 Worker。
- `admin` 模式下 admin 单实例是硬要求；多副本部署必须由外部编排保证只有一个副本拿到执行开关。
- 首版取源走签名 URL，内网直连优化只在 Worker 侧保留；长视频的下载阶段可能明显变慢。
- 回滚只需把 `transcode_executor` 改回 `worker` 并停掉 admin 本地循环（重启 admin 进程），已入队任务仍留在同一张表里。
