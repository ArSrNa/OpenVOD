# OpenVOD — 决策文档（Decision Records）

自建云点播（VOD）系统：媒资库、转码、加密分发、元数据、WebVTT 字幕。Monorepo，双端架构，目标部署形态为腾讯云 **EdgeOne Pages** 与 **SCF（Docker 容器）**，并保留自托管 Compose 退路。

> 本目录取代早期单页文档 `vod-deploy-edgeone-scf.html`（已从工作区删除），其中经过核实的平台事实已并入 ADR-0003 与 ADR-0006。

## 架构总览

```mermaid
flowchart LR
  APP["播放端 App / Web 播放器（hls.js、Safari、移动端原生内核）"]

  subgraph DP["分发端 Data Plane · apps/delivery（Go 1.26 + Chi）"]
    DAPI["REST API /v1：登录、元数据、播放会话、m3u8 改写、播放密钥、字幕"]
  end

  subgraph CP["管理端 Control Plane"]
    ADMIN["Admin（apps/admin · Next.js 全栈 + better-auth）"]
    WK["转码 Worker（apps/worker · ffmpeg + Bento4 常驻容器）"]
  end

  DB[("共享数据库 · Prisma：MySQL(TDSQL-C) / SQLite")]
  ST[("对象存储 · COS / MinIO（S3 兼容）：源片、HLS 分片、字幕")]
  CDN["EdgeOne CDN 加速域名（分片带签名直出）"]

  APP -->|"① 登录 / 元数据 / play（JWT）"| DAPI
  DAPI -->|"② 签发签名 m3u8 URL"| APP
  DAPI --> DB
  DAPI -.->|"④ 读原始清单 → 改写"| ST
  APP -->|"③ 带签名 URL 取分片"| CDN
  CDN --> ST
  ADMIN --> DB
  ADMIN --> ST
  WK --> DB
  WK --> ST
```

## 阅读顺序

1. [intent.md](./intent.md) — 项目意图、目标与非目标、成功标准
2. `decisions/` 按编号阅读；**ADR-0006（视频加密与播放密钥）为核心**
3. [spec.md](./spec.md) — 功能规范（媒资存储布局 / 媒资 ID / 控制面 API / 分发端 API）
4. [api.md](./api.md) — **HTTP API 参考**（管理端 `/api/admin/*` + 分发端 `/v1/*` 全部端点、请求 / 响应 / 错误码）
5. [open-questions.md](./open-questions.md) — 进入 specification 前必须关闭的问题
6. [dev-workflow.md](./dev-workflow.md) — 本地开发环境与工作流（启动、数据库、建号、排错）
7. [deploy-delivery.md](./deploy-delivery.md) — 分发端部署（SCF 容器 / EdgeOne Cloud Functions 双目标）
8. [deploy-apps.md](./deploy-apps.md) — 管理端与 Worker 镜像（构建上下文、Prisma 生成、硬约束）
9. [trial-env.md](./trial-env.md) — 体验环境启动 Runbook（用户对 Agent 说「启动一个体验环境」时执行：MySQL + RustFS 底座 + 三端起全）
10. [player-sdk-intent.md](./player-sdk-intent.md) — 播放器 SDK 意图（范围 / 边界 / 成功标准；已实现于 `packages/player-sdk`）
11. [player-sdk-spec.md](./player-sdk-spec.md) — 播放器 SDK 规范（公共 API / 四种鉴权 / 生命周期治理 / 测试验收 / 覆盖率与发布流水线）
12. [delivery-policy.md](./delivery-policy.md) — 用户级分发策略（ISSUE #66；已实现）
13. [admin-transcode-plan.md](./admin-transcode-plan.md) — 管理端本地转码落地计划（ADR-0029）
14. [job-timeline-spec.md](./job-timeline-spec.md) — 转码任务时间线规范（阶段时间戳 / 实时时间线 / 展开看流向与日志）

## 决策索引

| 编号 | 主题 | 状态 |
|---|---|---|
| [ADR-0001](./decisions/0001-monorepo-structure.md) | Monorepo 结构与工程化 | 已接受 |
| [ADR-0002](./decisions/0002-tech-stack.md) | 双端技术栈 | 已接受 |
| [ADR-0003](./decisions/0003-deployment-targets.md) | 部署目标与发布流水线 | 已接受（P0 已关闭） |
| [ADR-0004](./decisions/0004-database-and-orm.md) | 数据库与 ORM（Prisma 双方言） | 已接受 |
| [ADR-0005](./decisions/0005-storage.md) | 对象存储适配（本地 / S3） | 提议（待复核） |
| [ADR-0006](./decisions/0006-encryption-and-playback-keys.md) | 视频加密与播放密钥方案 | 已接受 |
| [ADR-0007](./decisions/0007-auth-and-users.md) | 鉴权与用户体系（JWT / 播放会话） | 已接受 |
| [ADR-0008](./decisions/0008-transcoding-pipeline.md) | 转码流水线（ffmpeg / HLS） | 提议（待复核） |
| [ADR-0009](./decisions/0009-subtitles.md) | 字幕方案（WebVTT） | 提议（待复核） |
| [ADR-0010](./decisions/0010-distribution-api-surface.md) | 分发端 API 面（v1） | 提议（待复核） |
| [ADR-0011](./decisions/0011-deployment-topology.md) | 部署拓扑：两应用共享数据面 | 已接受 |
| [ADR-0012](./decisions/0012-admin-oauth-login.md) | 管理端 OAuth 登录（OIDC + PKCE，双轨账号） | 已接受 |
| [ADR-0013](./decisions/0013-admin-nextjs-betterauth.md) | 管理端迁移 Next.js 全栈 + better-auth | 已接受 |
| [ADR-0014](./decisions/0014-transcode-template-storage.md) | 转码模板的存储位置（DB 表 + 任务快照） | 已接受 |
| [ADR-0015](./decisions/0015-env-vs-admin-settings.md) | 环境变量与系统设置的边界（env 最小集 + 启动向导 + MK 封装入库） | 已接受（同日修订） |
| [ADR-0016](./decisions/0016-media-categories-and-custom-metadata.md) | 媒资分类、描述与标签（自定义元数据投影 + 分发端公开白名单） | 已接受 |
| [ADR-0017](./decisions/0017-worker-deployment-modes.md) | Worker 部署双模式（常驻轮询 / HTTP 门铃）与 serverless 数据库适配 | 已接受 |
| [ADR-0018](./decisions/0018-watermark-templates.md) | 水印管理（模板落库 + watermark/ 分区 + ffmpeg 转码烧录） | 已接受 |
| [ADR-0019](./decisions/0019-signing-mode-pluggable.md) | 资产 URL 签名方式可插拔（S3 预签名 / CDN URL 鉴权 + 自定义提供者） | 已接受（设计定稿，未实现） |
| [ADR-0020](./decisions/0020-prisma-7-driver-adapters.md) | Prisma 7.10.1 + 驱动适配器（MySQL / SQLite 双方言） | 已接受 |
| [ADR-0021](./decisions/0021-media-product-visibility-and-default.md) | 媒资级转码产物展示与默认产物 | 已接受 |
| [ADR-0022](./decisions/0022-user-distribution-policy.md) | 用户级分发策略（列表范围 / 产物模板 / 字幕 / 并发） | 已接受（已实现） |
| [ADR-0023](./decisions/0023-audio-media.md) | 音频媒资（类型 / 元数据 / 封面 / audio-only HLS 转码与加密） | 已接受（已实现） |
| [ADR-0024](./decisions/0024-subtitle-formats-and-ttml-lyrics.md) | 字幕格式扩展与 TTML 歌词轨（VTT/SRT/LRC；ttml-lyrics 渲染） | 已接受（后端 + SDK + 播放器已实现） |
| [ADR-0025](./decisions/0025-distribution-type-and-category-kind.md) | 分发类型策略与分类按类型拆树 | 已接受（已实现） |
| [ADR-0026](./decisions/0026-original-file-access-policy.md) | 分发策略允许访问未转码原文件（伪产物 `original` + 签名直出） | 已接受（已实现） |
| [ADR-0027](./decisions/0027-admin-lifecycle-hooks.md) | 管理端生命周期 Hook（事件 → 自定义 Shell 脚本） | 已接受（已实现） |
| [ADR-0028](./decisions/0028-admin-runtime-db-bootstrap.md) | 管理端运行时初始化数据库（空库自动建表 + 向导日志） | 已接受（已实现） |
| [ADR-0029](./decisions/0029-admin-local-transcode.md) | 管理端本地转码执行模式（与 Worker 二选一） | 已接受 |
| [ADR-0030](./decisions/0030-av1-fmp4-post-encrypt.md) | AV1 转码（fMP4 + 后置 AES-128 加密） | 已接受 |
| [ADR-0031](./decisions/0031-s3-runtime-data.md) | 临时运行数据落对象存储（转码日志与状态探测） | 已接受（已实现） |
| [ADR-0032](./decisions/0032-media-content-hash-dedupe.md) | 媒资内容哈希查重（重复上传跳过 + 存量回填） | 已接受（已实现） |

状态语义：**已接受** = 用户已拍板，或沿用仓库既有决策（开发镜像 / 前期文档）；**提议（待复核）** = 本文档给出的推荐方案，specification 前需确认。

## 术语表

| 术语 | 含义 |
|---|---|
| 分发端 / Data Plane | 面向播放端 App 的 API + 密钥服务（Go），热路径 |
| 管理端 / Control Plane | 媒资、元数据、字幕、用户、密钥、转码管理（TS），常驻容器 |
| CEK | Content Encryption Key，每媒资随机的 AES-128 内容密钥，加密 HLS 分片 |
| MK | Master Key，主密钥，封装 CEK / JWT 私钥等敏感材料的根 |
| 播放会话（sid） | 分发端为一次点播签发的有状态会话，可吊销 |
| 签名 token | 自包含 HMAC-SHA256 短时凭证，附着在 m3u8 / 分片 / 密钥 / 字幕 URL 上 |
| ladder | 多码率转码档位组合（ABR） |
