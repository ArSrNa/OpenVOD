# ADR-0028：管理端运行时初始化数据库（空库自动建表）

- 状态：已接受（已实现）
- 日期：2026-12-06
- 关联：ADR-0004（任务队列 / 迁移）、ADR-0011（受限账号与迁移归属）、ADR-0015（首次启动向导）、ADR-0020（Prisma 7 driver adapter）

## 背景

空库直接 `docker compose up -d` 启动的体验有两个问题：

1. admin 镜像只跑 `next start`，没有任何建表动作；compose 也没有 migrate 一次性服务。数据表不存在时，容器健康检查仍显示 healthy（`/healthz` 进程存活即 200，`db` 字段只作观测），但登录页与所有业务接口直接报 `P2021 table ... does not exist`。
2. 部署者必须先手工进容器跑 `prisma migrate deploy`（MySQL）或 `db push`（SQLite），才能进入首次启动向导；这一步在文档里是运维操作，不是产品流程。

2026-12-06 用 MariaDB 11 空库验证时还发现：`20261128000000_audio_media` 删除了外键 `media_categories_parent_id_fkey` 唯一依赖的 `parent_id` 索引，空库迁移在该迁移处报 1553 中断。空库自动建表必须先把这类既有迁移问题修掉。

## 决策

**admin 进程承担"确保数据表可用"的调度职责，迁移仍由 `packages/db` 的 Prisma CLI 执行。**

- 触发点：首次打开管理端。`/setup` 页面拿到 `database_initialized:false` 后自动调用 `POST /api/setup/database`（SSE 流式日志），用户能看着它一行行走完。
  `instrumentation.register()` 只在启动时做一次只读探测并打印「未初始化，首次打开管理端会自动建表」，**不在进程启动时建表**——否则初始化会在几秒内静默完成，既看不到日志，也变成每次重启都跑一遍迁移。
- 执行顺序：`SELECT 1 FROM system_settings LIMIT 1` 探测 →
  - 连不上 / 库不存在：立即失败并给出原因，**不尝试建库**（MySQL 建库需要权限与命名决策，不属于初始化）；
  - 其余情况（含表已存在）：`spawn` `packages/db/node_modules/prisma/build/index.js`，MySQL 跑 `migrate deploy`，SQLite 跑 `db push`，cwd 固定 `packages/db`。迁移命令幂等，顺带把镜像升级带来的新迁移应用掉；
  - 执行后再探测一次：表可用即成功（`already_ready` / `initialized`），否则带退出码与日志失败。
- 日志进入进程内缓冲（上限 2000 行），SSE 回放给向导页；连接串凭据与环境变量赋值一律脱敏。
- 失败不缓存，`/setup` 页显示原因并提供「重试」，页面本身照常打开。
- `/api/setup` 在空库时返回 `200 {setup_completed:false, database_initialized:false, database_state, database_message}`，而不是 500；`POST /api/setup` 在建表前也会先确保表可用，绕过页面直接提交不会写到一个不存在的库。

## 理由

- 迁移文件、schema 归属与执行目录都在 `packages/db`，admin 只做调度，不复制迁移逻辑，ADR-0011「迁移只能由 packages/db 执行」仍然成立。
- 由页面触发而不是启动触发：初始化过程必须对部署者可见；同时避免每次容器重启都跑一遍迁移命令。
- 复用向导而不是新增部署步骤：ADR-0015 已经规定「首次进入管理台逐步配置」，建表是同一流程的前置动作。
- 探测优先于执行：库不可达时不 spawn 子进程，错误信息聚焦在 `DATABASE_URL`，不会用几十行迁移重试日志淹没真正原因。

## 约束与边界

- 只在 `NEXT_RUNTIME=nodejs` 且非 `phase-production-build` 时探测：`next build` 也会调用 `register`，构建期不能连库。
- 进程内单例去重；多副本同时首次访问时依赖 `migrate deploy` / `db push` 的幂等性。v1 部署形态（compose 单 admin 副本 / SCF 单容器）不触发并发建表。
- admin 的数据库账号需要 DDL 权限。delivery 仍用受限账号（ADR-0011），不受影响。
- 日志只保留在进程内，重启即清空；不做持久化。

## 顺带修复

- `20261128000000_audio_media`：不再删除 `media_categories_parent_id_idx`（外键唯一依赖的索引），
  两份 schema 补 `@@index([parentId])` 对齐。已应用该迁移的库结构不变；从未应用的空库现在能一次跑完 22 个迁移。

## 备选（否决）

- **compose 加一个一次性 migrate 服务**：只覆盖容器编排，源码直跑（`bun scripts/dev.ts`）仍要另一套；且首次建表失败的错误只会躺在 `docker compose logs` 里，用户看不到。
- **用 Prisma Client 的 DDL API 建表**：Prisma 7 没有运行时 DDL 接口，只能走 CLI。
- **启动时同步阻塞等迁移完成**：拖慢启动、放大数据库抖动的影响，健康检查与代理层容易先判失败。
