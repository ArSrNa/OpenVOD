# ADR-0008：转码流水线（ffmpeg / HLS）

- 状态：提议（待复核）
- 日期：2026-09-17
- 修订：2026-09-24 —— Worker 运行形态由「常驻容器」修订为双模式（resident 轮询 / http 门铃），见 ADR-0017
- 修订：2026-11-13 —— P0 表述收窄：禁止的是「请求-响应型事件函数」，允许满足四门槛的异步容器型函数（invoked 模式），见下文修订记录
- 修订：2026-12-09 —— AV1 输出改 fMP4 + 后置 AES-128（ADR-0030）；H.264/H.265 仍 TS
- 关联：ADR-0004、ADR-0005、ADR-0006、ADR-0014（模板存储）、ADR-0017（Worker 部署双模式）

## 背景

管理端要求「自定义 ffmpeg + HLS 加密」。平台约束：**转码禁止上函数**（P0），只能常驻容器 + 大磁盘。

## 决策

### 任务状态机

```
queued → probing → downloading → encoding → packaging → ready
                    ↘ failed（可重试 ≤3，指数退避）
                    ↘ cancelled（管理端取消：立即中断，终结态）
queued/probing/downloading/encoding/packaging 带 lease_until（Worker 心跳续期，崩溃过期重派）
media 状态与 job 状态联动（ready / transcoding / failed / archived…）
```

### Worker（apps/worker；2026-09-24 修订：常驻轮询 / HTTP 门铃双模式，见 ADR-0017）

1. 认领任务：**v1 统一用 CAS 条件更新**（`status ∈ 未终结 且 lease 为空/已过期` → 条件置 `PROBING`，受影响行数 = 1 才算认领成功）——MySQL 与 SQLite 语义一致、可测；本 ADR 原本设想的 MySQL `FOR UPDATE SKIP LOCKED`（`$queryRaw`）作为**高并发演进项**保留（CAS 已保证不重复认领，仅并发吞吐略低）。实现记录见 spec.md §5.1；
2. 预取源片到 `/tmp/jobs/{jobId}/`（本地卷）；
3. `ffprobe` JSON → 写回 `media.probe`（时长 / 分辨率 / 编码 / 码率 / 音轨）；
4. 按 **ladder 模板** 逐档 ffmpeg 转码 → HLS TS + AES-128（key_info，ADR-0006）+ 主 / 子清单；
5. 抽帧：poster（取帧规则可配）→ `cover/{mediaId}/`；
6. 产物按 [spec.md §1 布局](../spec.md)上传至适配存储 → 更新 `hls_keys` / `media` → 清理工作目录；
7. 失败：结构化错误入 `job.last_error`，重试超限 → failed（管理端可见 / 可重派）。

### 自定义 ffmpeg 的安全边界

- 模板 = **结构化 params JSON**（存储见 ADR-0014），由 Worker 的白名单 argv builder 编译为 **argv 数组命令**（变量插值 `{input} {outdir} {height} {bitrate} ...`），**永不经 shell 拼接**（防注入）；
- 全局 presets（管理端 CRUD）+ 每媒资 override（JSON）；
- 执行超时、输出大小上限、禁网络输入源；密钥文件路径仅 Worker 注入。

### 默认 ladder（可配）

| 档 | 分辨率 | 视频编码 | 码率 | 音频 |
|---|---|---|---|---|
| 1080p | 1920x1080 | libx264（preset veryfast，CRF 模式可配） | ~5000k | AAC 128k |
| 720p | 1280x720 | 同上 | ~2800k | AAC 128k |
| 480p | 854x480 | 同上 | ~1400k | AAC 96k |

- 容器格式 v1 = **TS**（与 ffmpeg AES-128 全分片加密兼容性最好）；fMP4 见 open-questions #5（Shaka Packager 已备，为 CENC / DRM 演进路径）。
- `hls_time 6s`，`hls_playlist_type vod`；主清单由 Worker 生成模板版。

## 理由

- ffmpeg 单工具覆盖转码 + 加密 + 清单，Shaka / Bento4 仅在 fMP4 / CENC 演进时启用（镜像已备，避免 v1 复杂化）。
- 表队列 + lease 重派满足单 Worker 起步、多 Worker 扩展（MySQL 模式下可横向加 Worker）。

## 备选（否决 / 搁置）

- SCF 事件函数转码：平台三重限制撞墙 —— 永久否决（P0）。
- 引入 Redis / BullMQ：多一个状态组件，DB 队列足够 —— 否决。
- 云转码（腾讯云 MPS）：与自持转码参数 / 密钥的目标冲突 —— 否决。

## 后果与风险

- Worker 磁盘峰值 ≈ 源片 + 全档产物 + 加密重写，需容量预估与告警（specification 定阈值）。
- libx264 CPU 转码速度有限，长视频任务小时级；硬件加速（QSV / NVENC）留作宿主机可选项，不进默认镜像。

## 修订记录

- **2026-10-17（`DOWNLOADING` 阶段落地：把「预取源片」从设计补回实现）**：本 ADR 第 2 条原本就是「预取源片到 `/tmp/jobs/{jobId}/`（本地卷）」，实现时让 ffmpeg 边流边转（HTTP 直读源片），带来两个后果——① 状态机分辨不出「拉取源片」与「转码」（用户只看到「转码中」），② ladder 多档时**每档各自重读一遍源片**。本次落地：`JobStatus` 增 `DOWNLOADING`（位于 `PROBING` 与 `ENCODING` 之间）；Worker 探测后把源片流式拉取到任务目录（`apps/worker/src/source-download.ts`：进度回调、字节数校验、读停滞上限 `idleTimeoutMs` 默认 60s），转码阶段输入**本地文件**；`transcode_jobs.progress`（0–100）记录当前阶段进度——`DOWNLOADING` 为下载字节占比，`ENCODING` 为（已完成档位数 + 当前档位 `out_time` / 源时长）/ 总档位数（argv 由模板编译器注入 `-progress pipe:1`，`runFFmpeg` 改 `spawn` 流式解析 stdout）。取舍：单档模板的「下载」与「编码」由重叠变为串行（网络已快时多出数秒），换来状态可读、进度可视、多档只下一次、编码不受网络抖动影响——按 ADR 原设计执行。
- **2026-11-12（任务取消落地：执行中可立即打断）**：此前管理端「停止」只是把任务置 `FAILED` 并清租约，租约有效（worker 正在执行）时直接 409——执行中的任务无法终止。本次落地：`JobStatus` 增终结态 `CANCELLED`、`transcode_jobs` 增 `cancel_requested_at`；管理端对执行中任务只写取消请求位，Worker 执行期每 2s 轮询（`job-store.isCancelRequested`），命中后置取消标志并 `AbortController.abort()`——**ffmpeg 子进程 SIGTERM（3s 宽限后 SIGKILL）**、源片拉取 `pipeline` 断开、封装上传逐对象止损，阶段边界另有同步检查点；收尾置 `CANCELLED` 且**不写 `last_error`**（取消不是故障），媒资回到执行前状态。所有执行期写库（状态 / 进度 / 续租）带 `status != CANCELLED` 守卫，取消不会被完成写覆盖；认领时若发现租约已过期的取消请求，直接收尾不执行。`restart` 扩展为 `FAILED | CANCELLED` 并清 `cancel_requested_at`。实现细节见 spec.md §5.1。
- **2026-11-13（P0 表述收窄：禁止的是「请求-响应型事件函数」，不是所有函数）**：原文「转码禁止上函数」把两类平台混为一谈。真正的硬约束是 ADR-0017 §4 的四条（执行时长 ≥ 任务时长 / 本地磁盘 ≥ 源片 + 产物峰值 / **响应返回后实例仍可继续后台执行** / 可缩零按量计费），而不是「是否叫函数」。据此收窄：
  - **仍然永久禁止**：请求-响应型事件函数（SCF 事件函数、EdgeOne Functions 等）——响应返回即冻结实例，转码必然被腰斩，且本地磁盘与执行时长都不够；
  - **允许**：满足上述四条、以「异步触发 + 单任务执行」形态运行的容器型函数（ADR-0017 §6 的 `invoked` 模式）。执行体仍是含 ffmpeg 与大磁盘的容器镜像，HTTP 只是触发入口；`resident` 仍是默认与主形态，`invoked` 是可选适配。
  - 附带结论：**大内存实例 ≠ 大磁盘**。`invoked` 部署必须把 `WORKER_JOBS_ROOT` 指向挂载的文件系统（CFS / NAS），否则 512MB 的 /tmp 装不下「源片 + 全档产物」峰值（1 小时 1080p 约 6GB 级）。
- **2026-12-19（任务时间线：记录阶段起点时间戳）**：`transcode_jobs` 新增 `probing_at` / `downloading_at` / `encoding_at` / `packaging_at`（expand 迁移，旧任务为 `NULL`）。认领时写 `probing_at` 并清空四列（重派只展示最新一轮）；进入 `DOWNLOADING` / `ENCODING` / `PACKAGING` 时由 `setStatus` 写对应列；终态终点取 `finished_at`；重启清空四列。管理端「转码任务」页在展开行中用 `react-av-timeline` 的 `TraceWaterfall` 展示阶段时间线（进行中任务默认展开、实时延展），同时展示阶段流向与下方日志（日志沿用 ADR-0031）。细节见 [job-timeline-spec.md](../job-timeline-spec.md) 与 spec.md §5.1。
