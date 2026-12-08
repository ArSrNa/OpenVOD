# 管理端 admin 镜像（ADR-0003 / ADR-0013：Next.js 全栈单容器，UI + API 同源无 CORS）
#
# 构建上下文必须是**仓库根**：admin 经 transpilePackages 直接消费 workspace 的 TS 源码包
# （@openvod/{db,shared,crypto,storage,transcode,transcode-runner,contracts}），且 packages/db 的两份
# Prisma 客户端要在镜像内生成。
#   docker build -f apps/admin/Dockerfile -t <tag> .
#
# 运行时为 **Node 22**（ADR-0013）；Next 16 用 standalone 产物，runtime 只复制追踪到的依赖，
# 不再把整个 build 工作区（devDependencies / .next 缓存 / 源码）搬进镜像。
# Bun 仍保留：Hook 的 BUN 运行时要用（ADR-0027）；Bun 只在构建期用于安装与跑脚本。
FROM oven/bun:1.4-debian AS bun-runtime

# 文字水印字体源（ADR-0029）：整包约 90MB，最终镜像只取编译需要的三个 ttc（约 65MB）。
FROM node:22-bookworm-slim AS fonts
RUN apt-get update \
 && apt-get install -y --no-install-recommends fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*

FROM node:22-bookworm-slim AS build

# Prisma 7 已移除 Rust 查询引擎，不再需要装 openssl（ADR-0020）；ca-certificates 供 HTTPS 校验
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && npm i -g bun@1
WORKDIR /app
# 整仓入上下文（.dockerignore 已剔除 node_modules / .next / 生成物 / 密钥）：
# 逐个 COPY 各 workspace 的 package.json 会更省缓存层，但新增包时容易漏，取舍见 docs/vod/deploy-apps.md
COPY . .
RUN bun install --frozen-lockfile
RUN bun run --cwd packages/db generate:mysql && bun run --cwd packages/db generate:sqlite
# 构建期必须给一个**占位** DATABASE_URL（ADR-0020，2026-11-15）：Prisma 7 的 driver adapter
# 在构造时就读 DATABASE_URL，而 admin 多个 lib 在模块顶层 `const db = getDb()`；
# next build 的 collect page data 会 import 这些模块 → 缺变量直接失败（Failed to collect page data for /jobs）。
# 构建期不连库，占位值够用；服务端代码运行时读容器 env，不会被内联进产物
RUN DATABASE_URL="file:/tmp/openvod-build-placeholder.db" DB_PROVIDER=sqlite bun run --cwd apps/admin build

# /setup 页的运行时建表仍要 Prisma CLI（devDependency，standalone 不追踪它）。
# 单独装一份自包含 CLI（约 253MB），避免把 bun store 里的 devDependencies 整包搬进 runtime。
RUN mkdir -p /opt/prisma-cli \
 && cd /opt/prisma-cli \
 && npm init -y > /dev/null \
 && npm i --omit=dev --no-audit --no-fund prisma@7.10.1 \
 && test -f node_modules/prisma/build/index.js

FROM node:22-bookworm-slim AS runtime

# ffmpeg（含 ffprobe）是管理端运行时硬依赖（spec.md §2.1 / §10.2 / ADR-0029）：
# 「生成元数据」「水印图片宽高探测」在本进程内跑 ffprobe；本机转码用 ffmpeg 编码。
# curl + jq 是生命周期 Hook 的保证命令（ADR-0027 §7）。
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates ffmpeg curl jq \
 && rm -rf /var/lib/apt/lists/* \
 && ffprobe -version > /dev/null \
 && curl --version > /dev/null \
 && jq --version > /dev/null

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    HOSTNAME=0.0.0.0 \
    PORT=8787
WORKDIR /app

# Next standalone：server.js + 追踪到的生产依赖；结构以仓库根为 tracing root。
COPY --from=build /app/apps/admin/.next/standalone/ /app/
# Bun 安装出来的顶层模块是软链（指向 standalone 已复制的 .bun store），server.js 的 require('next') 靠它解析
COPY --from=build /app/apps/admin/node_modules /app/apps/admin/node_modules
COPY --from=build /app/apps/admin/.next/static /app/apps/admin/.next/static
COPY --from=build /app/apps/admin/public /app/apps/admin/public
# 数据库初始化（ADR-0028）与 SQLite 相对路径基准
COPY --from=build /app/packages/db/prisma /app/packages/db/prisma
COPY --from=build /app/packages/db/prisma.config.ts /app/packages/db/prisma.config.ts
COPY --from=build /app/packages/db/generated /app/packages/db/generated
COPY --from=build /opt/prisma-cli/node_modules /app/prisma-cli/node_modules
# prisma.config.ts 从 packages/db 里 import "prisma/config"；给这个目录补两个软链
RUN mkdir -p /app/packages/db/node_modules \
 && ln -s /app/prisma-cli/node_modules/prisma /app/packages/db/node_modules/prisma \
 && ln -s /app/prisma-cli/node_modules/@prisma /app/packages/db/node_modules/@prisma

# 文字水印字体（ADR-0018 / ADR-0029）：drawtext 的 fontfile 指向这三个绝对路径；
# 缺字体时 ffmpeg 不报错，中文会渲染成豆腐块，所以构建期复制 + 运行期自检。
COPY --from=fonts /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc /usr/share/fonts/opentype/noto/
COPY --from=fonts /usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc /usr/share/fonts/opentype/noto/
COPY --from=fonts /usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc /usr/share/fonts/opentype/noto/
RUN test -f /usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc \
 && test -f /usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc \
 && test -f /usr/share/fonts/opentype/noto/NotoSerifCJK-Regular.ttc

# Hook 的 Node.js 脚本（Bun 运行时）：二进制与 node:22-bookworm 同为 Debian bookworm glibc
COPY --from=bun-runtime /usr/local/bin/bun /usr/local/bin/bun
RUN bun --version > /dev/null \
 && test -f /app/apps/admin/server.js \
 && test -f /app/prisma-cli/node_modules/prisma/build/index.js

EXPOSE 8787
# standalone 的入口是 server.js，监听 PORT（不是 next start 的 -p）；ADMIN_PORT 继续作为对外口径。
CMD ["sh", "-c", "cd /app/apps/admin && export PORT=${ADMIN_PORT:-8787} && exec node server.js"]
