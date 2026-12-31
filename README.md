# OpenVOD

[![push 构建](https://cnb.cool/arsrna/media/openvod/-/badge/git/latest/ci/status/push?branch=main)](https://cnb.cool/arsrna/media/openvod/-/pipeline)
[![tag_push 发版](https://cnb.cool/arsrna/media/openvod/-/badge/git/latest/ci/status/tag_push)](https://cnb.cool/arsrna/media/openvod/-/pipeline)
[![单测覆盖率](https://cnb.cool/arsrna/media/openvod/-/badge/git/latest/testing/unit/coverage)](https://cnb.cool/arsrna/media/openvod/-/insight)
[![npm](https://img.shields.io/npm/v/openvod-jssdk?label=openvod-jssdk)](https://www.npmjs.com/package/openvod-jssdk)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](./LICENSE)
[![Stars](https://cnb.cool/arsrna/media/openvod/-/badge/star)](https://cnb.cool/arsrna/media/openvod)
[![Forks](https://cnb.cool/arsrna/media/openvod/-/badge/fork)](https://cnb.cool/arsrna/media/openvod)

![](images/index.png)

自己搭的点播系统。视频和音频都能上传、分类、转码、加密、加字幕和歌词，再发给用户播放。

内容可以加密，也能按用户设置不同的播放范围。

DEMO：https://live.arsrna.cn/vod?id=48063902

## 媒体资产和标签管理
上传后的视频和音频都在这里管理：看文件信息、转码结果、字幕和歌词，也能拿到给观众用的播放地址。分类可以分很多层，加上分类和标签后筛选更快。

![](images/media-management.png)

![](images/media-info.png)

## 音频和歌词

1.3.0版本开始，新增了音频功能，可以开始制作你的音乐站了！与视频类似，音频媒资允许统一管理，然后统一分发，也加入了HLS加密功能，让音频也有私有化HLS加密。加入了特色ttml歌词管理，可以实现Apple Music歌词的效果，你可以上传自己的ttml歌词，或者参考 https://music-2026.arsrna.cn 动画效果。

我们也提供了基础歌词库：[https://cnb.cool/arsrna/lyrics-db](https://cnb.cool/arsrna/lyrics-db)，以及API文档，可参考使用。歌词展示组件是开源的，欢迎体验及反馈：[https://cnb.cool/arsrna/os/ttml-lyrics](https://cnb.cool/arsrna/os/ttml-lyrics)

![](images/lyrics-preview.png)

## 转码、加密与用户管理
在管理端选好转码模板就能下发任务。视频可以调分辨率、码率和格式；音频用 AAC。Worker 可以跑在本机，也可以跑在云上。

HLS 内容可以用 AES-128 加密，别人下载到文件也直接播不了。

![](images/transcode.png)

## 播放端（播放演示 App）

播放端 Demo（`apps/player`）演示观众看到的页面：不用登录就能看媒资列表、播放视频或音频，加密内容在浏览器里解密。支持切换清晰度、选字幕和歌词，页面上也有码率、编码、分类等元数据。

![](images/player-list.png)

- 技术栈与管理端同一条播放器路线：Next.js 16 + antd + Video.js v10（`@videojs/react`）；只消费分发端 `/v1` API——不连数据库、不需要管理端登录；
- 接入逻辑收敛在**播放器 SDK**（`packages/player-sdk`，零运行时依赖、播放器无关）：登录 / 会话复用 / token 自动续签 / 清晰度切换由 SDK 治理，页面只保留 UI 与换源；已发布为 npm 包 [`openvod-jssdk`](https://www.npmjs.com/package/openvod-jssdk)（同步发 CNB 制品库），第三方接入见 [packages/player-sdk/README.md](./packages/player-sdk/README.md)（设计权威：docs/vod/player-sdk-spec.md）；
- **免登录**：服务端用「预览播放账号」自动向分发端换 JWT（凭据不下发浏览器），账号用 `bun apps/admin/scripts/bootstrap-playback.ts <用户名> <口令≥8位>` 创建；已配置 `DELIVERY_PREVIEW_*` 时会自动复用；
- **同源代理**：浏览器的分发端请求（API / 清单 / 密钥 / 字幕）全部经 player 服务端 `/api/delivery/**` 转发，只需服务端配 `DELIVERY_BASE_URL`（不再需要浏览器视角地址与 `DELIVERY_CORS_ORIGINS`）；仅**分片直连对象存储**需对象桶 CORS 放行播放端源站（同管理端预览的前提），未放行时页面会给出提示；
- 定位本地 / 内网体验，**不建议公网暴露**（任何能打开页面的人都能用预览账号播放全部 READY 媒资）。

启动（源码直跑；读取根 `.env`，端口 `PLAYER_PORT` 默认 `3100`）：

```bash
bun scripts/dev.ts player     # 前台调试；浏览器打开 http://localhost:3100
```

也可以走容器镜像（与 admin / worker 同一份编排，镜像由流水线预构建）：

```bash
task image:player             # 本地构建（或 CNB 仓库页「构建player（Docker）」按钮；打 tag 发版会一并产出）
sh scripts/compose.sh up      # 与 admin / worker 一起拉起，播放端 http://localhost:3100
```

打开列表能出封面就说明全链路通了；未配置预览账号 / 分发端未启动 / CORS 未放行时，页面都会给出对应提示。
更多细节见 [docs/vod/spec.md §11](./docs/vod/spec.md)（功能规格）、[docs/vod/env-vars.md](./docs/vod/env-vars.md)（`PLAYER_*` 变量）、[docs/vod/deploy-apps.md](./docs/vod/deploy-apps.md)（镜像与 compose）。

## 让 AI 协助部署

把需求交给 AI，让它按仓库里的说明完成配置和启动。例如说「启动一个体验环境」，AI 会按 [体验环境说明](./docs/vod/trial-env.md) 准备数据库、对象存储并启动全部服务。环境配置、建号和排错见 [开发流程](./docs/vod/dev-workflow.md)。

# 更多文档

- [OpenVOD-接入指南](https://arsrna-it.feishu.cn/docx/QcxCdkqCvoPo4hx1OMvcf7yUnjf)
- [OpenVOD-使用指南](https://arsrna-it.feishu.cn/docx/AkiHdYKRuonHNPxek6Ec8aponac)
- [OpenVOD-CDN指南](https://arsrna-it.feishu.cn/docx/KNVrdnZNboNcsaxQNO9c8i89nRf)

# 开始

## 快速试用

**⚠️注意！！！启动前需要把 `.cnb.yml` 中默认引用的密钥仓库换成自己的，或暂时删除该引用；配置方法见[密钥仓库](#密钥仓库)。**


Fork 本仓库到自己的组织，进入 CNB 云原生开发即可开始。启动前需要把 `.cnb.yml` 中默认引用的密钥仓库换成自己的，或暂时删除该引用；配置方法见[密钥仓库](#密钥仓库)。

不想先准备云上的数据库和对象存储时，可用仓库内置的开发编排，在 CNB 云原生开发环境或装有 Docker 的机器上启动 MySQL 与 RustFS：

```bash
bun i
sh scripts/compose-infra.sh up       # 启动 MySQL + RustFS：生成凭据、等待就绪、创建分发端受限账号
sh scripts/compose-infra.sh init-env # 生成 .env.trial（连接串指向本地 MySQL，不改根 .env）
```

已准备好：

| 组件 | 地址 | 说明 |
|---|---|---|
| MySQL 8.4 | `127.0.0.1:3306`，库 `openvod` | 业务账号 `openvod`，root 与业务口令见凭据文件 |
| RustFS（S3 API） | `http://127.0.0.1:9002` | AK/SK 随机生成；之后填进管理端 `/setup` 向导 |
| RustFS 控制台 | `http://127.0.0.1:9003` | 建桶 / 浏览对象；CNB 预览地址用 `sh scripts/compose-infra.sh url` |
| 受限账号 `openvod_ro` | 同库 | 分发端专用，脚本自动创建 |

启动服务：

```bash
task db:generate                                          # 生成 Prisma 客户端
set -a && . ./.env.trial && set +a && task db:migrate     # 建表（Prisma 从环境读连接串）
bun scripts/dev.ts --env-file .env.trial admin            # 管理端（自动带转码服务），/setup 向导的 S3 参数填 RustFS
bun scripts/dev.ts --env-file .env.trial delivery         # 分发端
bun scripts/dev.ts --env-file .env.trial player           # 播放端（免登录；预览账号用 bootstrap-playback.ts 创建）
```

注意：

- 凭据保存在 `.run/infra.env`；`reset` 会删除数据卷并清空数据，`down` 保留数据。
- `up` 可重复执行，不改根 `.env`。`init-env` 生成的 `.env.trial` 以根 `.env` 为底，只覆盖数据库相关三个键。后续 `dev.ts` 命令都要带 `--env-file .env.trial`；Prisma 命令不识别该文件，先执行 `set -a && . ./.env.trial && set +a`。
- 端口绑定 `127.0.0.1`，默认使用 `9002/9003` 避开本机常驻服务；可用 `INFRA_*` 环境变量修改端口、镜像和绑定地址。
- `.env.trial` 中的 `127.0.0.1` 连接串只适用于源码启动；使用容器镜像时容器内的 `127.0.0.1` 是容器自身，需要改成容器可访问的地址。
- 空库建表遇到 `P3014` 时，使用 `env` 子命令打印的 root 连接串，或按 [开发流程](./docs/vod/dev-workflow.md) 处理。
- 这套编排仅用于本地开发；生产请使用 TDSQL-C / 云 MySQL 与 COS 等云服务和独立的受限账号。

## 准备

### 运行环境

CNB 云原生开发已预装所需工具，Fork 后直接进入即可。本地运行需要 Bun、Node.js、Go 以及 ffmpeg / ffprobe，安装方式见各工具官网或 [OpenVOD-接入指南](https://arsrna-it.feishu.cn/docx/QcxCdkqCvoPo4hx1OMvcf7yUnjf)。

### 密钥仓库

在 CNB 云原生开发中，建议把配置放在密钥仓库，配置格式为 YAML（`key: "value"`），与 `.env` 的 `key=value` 不同。详细说明见 [CNB 密钥仓库文档](https://docs.cnb.cool/zh/repo/secret.html)。

新建密钥仓库（如 `arsrna/media/openvod-secrets`），创建 `env.dev.yml`：

```yaml
allow_slugs: "arsrna/media/openvod"   # 仅本项目可引用（声明任一 allow_* 则全部参与校验）
OPENVOD_ENV_B64: "RGFUQUJBU0VfVVJMPS4uLg=="
# 或逐项写法：DATABASE_URL: "..."、MASTER_KEYS: "1:<64位hex>" ...
```

复制文件地址，填入 `.cnb.yml` 的 `vscode.imports`：

```yaml
$:
  vscode:
    imports:
      - https://cnb.cool/你的密钥仓库/-/blob/main/env.dev.yml
```

`.cnb.yml` 已包含 `sh scripts/gen-env.sh --force` 步骤，会用密钥仓库中的变量生成 `.env`，新终端会自动加载。注意：

- `.cnb.yml` 的 `env:` 优先级高于 `imports`，不要用同名变量覆盖密钥。
- 轮换密钥只需修改密钥仓库文件，下次启动生效。
- `MASTER_KEYS` 在管理端、转码服务、分发端必须一致；`URL_SIGN_KEY_HEX` 为 64 位十六进制。

### 对象存储

视频、音频、字幕、图片等文件存放在对象存储，支持所有兼容 S3 协议的服务，如腾讯云 COS、AWS S3、阿里云 OSS、华为云 OBS、MinIO、RustFS。需要准备以下信息（以腾讯云 COS 为例）：

- 接入点 `Endpoint`，含协议，例如 `https://cos.ap-guangzhou.myqcloud.com`
- 地域 `Region`，例如 `ap-guangzhou`
- 存储桶 `Bucket`，例如 `openvod-130000000001`
- 访问密钥 `SecretId`、`SecretKey`
- 加速域名（可选）：建议使用 CDN 私有回源，避免存储桶公开读并节省流量，见 [OpenVOD-CDN指南](https://arsrna-it.feishu.cn/docx/KNVrdnZNboNcsaxQNO9c8i89nRf)
- 寻址方式：腾讯云等使用 `{bucket-name}.cos.{region}.myqcloud.com`，MinIO 等使用 `{endpoint}/{bucket-name}`，按所用服务选择

访问密钥建议使用子账号，只授予对应存储桶的读写权限。

### 数据库

支持 SQLite 与 MySQL。SQLite 用于本地开发和单机同卷自托管（三个服务共用一个库文件）；跨机器或部署到云函数时必须使用 MySQL，生产环境建议使用 MySQL 主从高可用。

数据库需能被管理端、分发端、转码服务访问。连接地址格式：

- MySQL：`mysql://用户名:密码@主机:端口/数据库`
- SQLite：`file:./dev.db`

开发环境建议使用 `DB_PROVIDER=sqlite` 和 `DATABASE_URL="file:./dev.db"`，用 `task db:push` 建表；使用 MySQL / TDSQL-C 时的客户端生成、迁移和空库初始化见 [开发流程](./docs/vod/dev-workflow.md)。

## 环境变量

项目运行需要一份 `.env`，保存数据库地址、密钥等配置。按使用场景选择生成方式。

### 方式一：问答式向导

```bash
task env:init
```

按提示回答几个问题即可：

1. **数据库类型**：本地开发选 `sqlite`，正式部署选 `mysql`
2. **密钥**：回车自动生成；管理端、转码服务、分发端共用
3. **端口**：默认管理端 `8787`、分发端 `9000`
4. **其他高级配置**：直接跳过，之后可在管理端网页内配置

生成后 `.env` 仅当前用户可读；已有 `.env` 时会先询问是否覆盖。各变量含义见 `.env.example`。

### 方式二：从密钥仓库生成（CNB 云原生开发）

已在[密钥仓库](#密钥仓库)配置好变量时，云原生开发会自动生成 `.env`，也可以手动执行：

```bash
sh scripts/gen-env.sh
```

完整用法：

| 用法 | 说明 |
| --- | --- |
| `sh scripts/gen-env.sh` | 生成 `.env`（已存在则跳过） |
| `sh scripts/gen-env.sh --force` | 覆盖已有 `.env`（轮换密钥后用；云原生开发默认使用） |
| `sh scripts/gen-env.sh --stdout` | 只打印结果，不写入文件 |
| `sh scripts/gen-env.sh --check` | 检查必需变量齐全且不是 `.env.example` 中的占位值（`STRICT=1` 时缺失则退出码为 1） |
| `sh scripts/gen-env.sh -o apps/admin/.env -t .env.example` | 指定输出文件和模板 |

变量优先取 `OPENVOD_ENV_B64`（完整 `.env` 的 base64）：

```bash
base64 -w 0 .env                       # macOS 用 base64 -i .env
OPENVOD_ENV_B64=... sh scripts/gen-env.sh --force
```

未提供 `OPENVOD_ENV_B64` 时，按 `.env.example` 模板读取同名环境变量，模板外的键用 `EXTRA_ENV_KEYS` 追加（如 `EXTRA_ENV_KEYS=MYSQL_ROOT_PASSWORD,MYSQL_PASSWORD`）。

`.env` 已加入 `.gitignore`，不要提交到代码仓库。

## 启动

完成配置后执行：

```bash
bun i
sh scripts/gen-env.sh      # 或 task env:init
task db:generate
task db:push               # SQLite 建表
task contracts
task vectors
bun scripts/dev.ts
```

`bun scripts/dev.ts` 不带参数时会询问要启动的服务和运行方式，端口读取 `.env` 中的 `ADMIN_PORT`、`DELIVERY_LISTEN`、`PLAYER_PORT`。也可以直接指定：

| 服务 | 端口 | 启动命令 |
|---|---|---|
| 管理端 | `:8787`（`ADMIN_PORT`） | `bun scripts/dev.ts admin`（同时后台启动转码服务）或 `task dev:admin` |
| 分发端 | `:9000`（`DELIVERY_LISTEN`） | `bun scripts/dev.ts delivery` 或 `task dev:delivery` |
| 转码服务 | — | `bun scripts/dev.ts worker` 或 `task dev:worker`（需 ffmpeg / ffprobe）；启动管理端时自动带起 |
| 播放端 | `:3100`（`PLAYER_PORT`） | `bun scripts/dev.ts player`（免登录；播放依赖分发端和预览账号） |
| 全部（后台） | — | `bun scripts/dev.ts all --background`，另支持 `stop`、`status`、`logs <服务>` |

## 容器运行

除源码启动外，也可以用容器运行：根目录编排一次启动管理端、转码服务和播放端；`compose/<服务>/` 每端独立启动，适合分机部署或只运行某一端。

### 一次启动全部

在 CNB 云原生开发环境、CVM 或轻量服务器上，一条命令启动全部常驻服务：

```bash
bun start   # 等价 sh scripts/compose.sh up：docker compose pull + up -d
```

- 启动管理端、转码服务、播放端三个容器（编排见根目录 `docker-compose.yml`），端口取 `.env` 的 `ADMIN_PORT` / `PLAYER_PORT`；变量从 `.env` 读取，容器内变量也来自 `.env`。分发端不在该编排内，需部署到 EdgeOne 或 SCF。
- 镜像由流水线预构建（`task image:admin` / `task image:worker` / `task image:player`，或 CNB 页面「构建admin/worker/player（Docker）」按钮）；本地已有同名镜像时，拉取失败会直接使用本地镜像。
- 停止用 `docker compose down`；其他操作用 `sh scripts/compose.sh {down|ps|logs [服务]|restart [服务]|url}`。

### 分别启动

`compose/` 下每个服务一份独立编排，变量直接写在编排文件里（不读 `.env`），适合分机部署或只调整某一端：

| 目录 | 服务 | 端口 | 最小变量 |
|---|---|---|---|
| `compose/admin/` | 管理端 | `8787` | `DATABASE_URL`、`DB_PROVIDER`、`MASTER_KEYS` |
| `compose/worker/` | 转码服务 | — | `DATABASE_URL`、`DB_PROVIDER`、`MASTER_KEYS` |
| `compose/delivery/` | 分发端 | `9000` | `DATABASE_URL`、`MASTER_KEYS` |
| `compose/player/` | 播放端 | `3100` | `DELIVERY_BASE_URL`、`PLAYER_PREVIEW_USERNAME` / `PLAYER_PREVIEW_PASSWORD` |

```bash
(cd compose/admin    && docker compose pull && docker compose up -d)
(cd compose/worker   && docker compose pull && docker compose up -d)
(cd compose/delivery && docker compose pull && docker compose up -d)
(cd compose/player   && docker compose pull && docker compose up -d)
```

- 镜像统一来自制品库 `docker.cnb.cool/arsrna/media/openvod/{admin,worker,delivery,player}:latest`，编排文件不含 `build`；修改源码后通过流水线或本地 `task image:*` 构建并推送新镜像。
- 至少修改两个变量：`DATABASE_URL` 指向容器可访问的 MySQL（容器内 `127.0.0.1` 指容器自身，编排默认用 `host.docker.internal` 并通过 `extra_hosts: host-gateway` 兼容 Linux）；`MASTER_KEYS` 在各服务中保持一致。
- 其他配置无需填写：对象存储凭据、播放签名密钥、播放域名、TTL 等在管理端首次启动向导（`/setup`）写入 `system_settings`，各服务连同一个库即可读取；未运行向导时，各文件末尾保留了 `S3_*` / `URL_SIGN_KEY_HEX` 兜底配置。
- 播放端只需配置 `DELIVERY_BASE_URL`（容器可访问的分发端地址），浏览器请求经 `/api/delivery` 同源代理；预览账号用 `bun apps/admin/scripts/bootstrap-playback.ts <用户名> <口令≥8位>` 创建。
- 可与一次启动全部混用，但同一服务不要同时启动（端口冲突，转码服务只能单实例）。

数据库选择、管理员建号、常见报错见 [开发流程](./docs/vod/dev-workflow.md)。
