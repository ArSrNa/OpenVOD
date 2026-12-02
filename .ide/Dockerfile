# ============================================================================
# CNB 云开发环境镜像（.cnb.yml: .build-dev-image）
#
# 基础镜像：docker.cnb.cool/arsrna/dev-image/go:latest（源码 arsrna/dev-image/go）
# 已内置：Ubuntu 24.04 / Go 1.27 + gopls·dlv·golangci-lint·air·gofumpt / Node 25.8（nvm）/
#         code-server / git·git-lfs·jq / build-essential·cmake
# 本文件只补本仓库缺的那几样，不再自己装 Go：
#
#   运行时                Bun ≥1.4（管理端 / Worker / 全部脚本，文档约定禁用 npm/pnpm/yarn）
#   转码链路              ffmpeg + ffprobe（配 fonts-noto-cjk：文字水印 drawtext 要 fontfile）
#   双语言契约            quicktype（zod → JSON Schema → Go struct，防模型漂移）
#   数据库 / 对象存储      mysql-client（TDSQL-C）+ sqlite3 + MinIO Client mc
#   部署                  Docker CLI + buildx（daemon 由 CNB `services: docker` 提供）
#   连通性排查            nc / dig / ping
#
# Go 用基础镜像自带的 1.27，go.mod 声明 `go 1.26.0` 由 1.27 工具链正常构建；
# 不要在这里装第二个 Go——PATH 里两个版本互相盖会把「本机是哪个 Go」变成玄学。
#
# 注意：SCF 为 x86，构建部署镜像必须 docker buildx build --platform linux/amd64
# ============================================================================

FROM docker.cnb.cool/arsrna/dev-image/go:latest

# BuildKit 自动注入 TARGETARCH；无 BuildKit 时各步骤 ${TARGETARCH:-amd64} 兜底为 amd64
ARG TARGETARCH

# ---- 可锁定的版本（升级时只改这里） ----
# Bun：官方脚本，用 install.sh 的校验和而不是硬编码 sha（换版本不必再算一次）
ARG BUN_VERSION=1.4.0
ARG DOCKER_CLI_VERSION=29.6.2
ARG MC_VERSION=RELEASE.2025-08-13T08-35-41Z

# 基础镜像已设 TZ / GOROOT / GOPATH / PATH，这里只追加 /usr/local/bin 之外的补充
ENV BUN_INSTALL=/usr/local/bun \
    PATH=/usr/local/bun/bin:${PATH}

# ---------------------------------------------------------------------------
# 1) Bun —— 本仓库唯一的 JS 运行时（bun install / bun test / bun <脚本>）
# ---------------------------------------------------------------------------
RUN set -eux; \
    curl -fsSL https://bun.sh/install | bash -s "bun-v${BUN_VERSION}"; \
    bun --version

# ---------------------------------------------------------------------------
# 2) 系统工具 + 数据库客户端 + 转码链路
#    基础镜像已换腾讯源并装好 ca-certificates / curl / jq / git，这里只补缺的
# ---------------------------------------------------------------------------
RUN set -eux; \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        procps less iputils-ping netcat-openbsd bind9-dnsutils \
        ffmpeg \
        fonts-noto-cjk \
        mysql-client \
        sqlite3 \
    ; \
    rm -rf /var/lib/apt/lists/*

# ---------------------------------------------------------------------------
# 3) Docker CLI + buildx —— 构建 linux/amd64 镜像并推送 TCR（SCF 仅接受同地域 TCR）
#    daemon 由 CNB `services: docker` 提供，这里只装客户端
# ---------------------------------------------------------------------------
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      arm64) DK_ARCH=aarch64;; \
      *)     DK_ARCH=x86_64;; \
    esac; \
    curl -fsSL "https://download.docker.com/linux/static/stable/${DK_ARCH}/docker-${DOCKER_CLI_VERSION}.tgz" -o /tmp/docker.tgz; \
    tar -xzf /tmp/docker.tgz -C /tmp; \
    mv /tmp/docker/docker /usr/local/bin/docker; \
    mkdir -p /usr/local/lib/docker/cli-plugins; \
    if [ -f /tmp/docker/docker-buildx ]; then \
      mv /tmp/docker/docker-buildx /usr/local/lib/docker/cli-plugins/docker-buildx; \
    else \
      BXV="$(curl -fsSL https://api.github.com/repos/docker/buildx/releases/latest | grep -oP '"tag_name":\s*"v\K[^"]+' | head -1)"; \
      curl -fsSL -o /usr/local/lib/docker/cli-plugins/docker-buildx \
        "https://github.com/docker/buildx/releases/download/v${BXV}/buildx-v${BXV}.linux-${TARGETARCH:-amd64}"; \
    fi; \
    chmod +x /usr/local/bin/docker /usr/local/lib/docker/cli-plugins/docker-buildx; \
    rm -rf /tmp/docker /tmp/docker.tgz; \
    docker --version; \
    docker buildx version

# ---------------------------------------------------------------------------
# 4) MinIO Client (mc) —— 本地 MinIO / COS（S3 兼容）调试，代码不变
# ---------------------------------------------------------------------------
RUN set -eux; \
    case "${TARGETARCH:-amd64}" in \
      arm64) MC_ARCH=linux-arm64;; \
      *)     MC_ARCH=linux-amd64;; \
    esac; \
    curl -fsSL -o /usr/local/bin/mc \
      "https://github.com/minio/mc/releases/download/${MC_VERSION}/mc.${MC_ARCH}.${MC_VERSION}"; \
    chmod +x /usr/local/bin/mc; \
    mc --version

# ---------------------------------------------------------------------------
# 5) npm 全局工具
#    quicktype : 契约生成 —— zod -> JSON Schema -> Go struct，生成物入库 + CI git diff 门禁
#    （EdgeOne CLI 不装：scripts/edgeone.ts 用 bunx 固定版本调用，装的版本再新也用不上）
# ---------------------------------------------------------------------------
RUN set -eux; \
    npm install -g --silent quicktype; \
    npm ls -g --depth=0; \
    quicktype --version

# ---------------------------------------------------------------------------
# 6) ffmpeg/ffprobe wrapper —— 隔离 CodeBuddy 终端注入的 LD_LIBRARY_PATH
#    CodeBuddy 终端会在运行时把 LD_LIBRARY_PATH 指向 /root/.codebuddy-server-cn/
#    .../lib，其自带旧版 libstdc++.so.6（缺 GLIBCXX_3.4.29~3.4.32）会遮蔽系统库，
#    导致系统 ffmpeg/ffprobe 报 "GLIBCXX_3.4.32 not found" 无法启动。
#    在 /usr/local/bin（PATH 优先于 /usr/bin）放置 wrapper，运行时清空该变量；
#    仅影响 ffmpeg/ffprobe 自身，不影响 CodeBuddy 工具链。
# ---------------------------------------------------------------------------
RUN set -eux; \
    printf '#!/bin/sh\nLD_LIBRARY_PATH= exec /usr/bin/ffmpeg "$@"\n'  > /usr/local/bin/ffmpeg; \
    printf '#!/bin/sh\nLD_LIBRARY_PATH= exec /usr/bin/ffprobe "$@"\n' > /usr/local/bin/ffprobe; \
    chmod +x /usr/local/bin/ffmpeg /usr/local/bin/ffprobe; \
    LD_LIBRARY_PATH=/nonexistent ffmpeg -version | head -1; \
    LD_LIBRARY_PATH=/nonexistent ffprobe -version | head -1

# ---------------------------------------------------------------------------
# 7) 自检 —— 少一样就让构建失败，别等进了容器才发现
# ---------------------------------------------------------------------------
RUN set -eux; \
    go version; \
    golangci-lint version; \
    bun --version; \
    node -v; \
    git lfs version; \
    mysql --version; \
    sqlite3 --version

WORKDIR /workspace
