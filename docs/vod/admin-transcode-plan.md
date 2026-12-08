# 管理端本地转码落地计划

对应 [ADR-0029](./decisions/0029-admin-local-transcode.md)。目标：加一个可开关的 admin 本地转码模式，`worker` 模式保持现状。

## 非目标

- 不改管理台 UI、HTTP API、任务状态机、产物布局、契约与分发端。
- 不做 admin 模式横向扩展，不做分布式执行锁。
- 不把转码放进请求-响应链路，不解除 ADR-0008 的 P0 限制。
- 首版不移植 Worker 的取源通路测速（`s3_endpoint_internal`）。

## 步骤

- [x] 1. 决策与计划：ADR-0029、本文档、文档索引更新。
- [x] 2. 抽共享包 `@openvod/transcode-runner`
  - `executor.ts` / `job-store.ts` / `media-store.ts` / `media-key-store.ts` / `media-keys.ts` / `key-files.ts`
  - `source-download.ts` / `source-fetch.ts` / `job-log.ts`
  - `runner.ts`：`runTranscodeOnce` / `drainTranscode`，含 Hook 派发与日志尾部
  - 执行器里 `Bun.file()` → `readFile()`
  - `apps/worker/src` 原路径改为再导出，Worker 入口改调共享 `runner`
- [x] 3. 开关与通知
  - `packages/shared` 加 `transcode_executor` 键与默认值 `worker`
  - `apps/admin/src/lib/settings.ts` 加枚举校验与 env `TRANSCODE_EXECUTOR`
  - 任务设置页把 `worker_mode` 与 `transcode_executor` 合成为「转码推送模式」下拉，新增「本机转码」；`settings-editor` 做复合键展开与回读
  - `notifyWorkerWake` 在 `admin` 模式直接跳过
- [x] 4. 管理端后台执行器
  - `apps/admin/src/lib/transcode-runner.ts`：单实例串行循环，复用共享 `runner`
  - `instrumentation.ts` 仅在 Node 运行时、非构建期启动
  - `ADMIN_JOBS_ROOT` 任务目录；水印字体启动自检
- [x] 5. 镜像与编排
  - `apps/admin/Dockerfile` 临时 stage 装 `fonts-noto-cjk`，runtime 只复制三个 ttc
  - admin 改 Next standalone 产物；runtime 只复制追踪到的依赖，Bun 运行时保留给 Hook；Prisma CLI 单独装一份供 `/setup` 建表
  - `docker-compose.yml` 给 admin 挂 `.run/admin-jobs`
  - 更新 `env-vars.md` / `deploy-apps.md`
  - `scripts/ci/changed-scope.sh` 的 `WORKER_PATHS` 纳入 `@openvod/transcode-runner`（共享执行器改动要同时触发两个镜像）
- [x] 6. 测试与验证
  - 设置键枚举单测：`worker` / `admin` / 非法值
  - 现有 Worker 测试保持通过（路径经再导出不变）
  - 真实转码回归：多模板 + 加密 + 文字水印 + 取消 / 重启 / 日志 / Hook

## 切换方式

默认不用改任何配置，仍是 Worker 模式。

切到 admin 模式：

1. 停掉 Worker；
2. 只在**一个** admin 实例上把 `transcode_executor` 设为 `admin`（或设 `TRANSCODE_EXECUTOR=admin` 后重启 admin）；
3. 确认 admin 容器挂了大磁盘到 `ADMIN_JOBS_ROOT`，日志出现「本地转码执行器已启动」；
4. 发起一次转码，在任务页确认状态推进与日志输出。

回滚：把 `transcode_executor` 改回 `worker`（或去掉 env 并重启 admin），再启动 Worker。未完成任务留在 `transcode_jobs`，由 Worker 按 lease 规则继续认领。

## 验证命令

```bash
bun test
go -C apps/delivery test ./...
bunx tsc --noEmit -p apps/admin/tsconfig.json
bunx tsc --noEmit -p apps/worker/tsconfig.json
```

镜像与端到端人工验证：

```bash
task image:admin
task image:worker
# 用两个模板（一个加密、一个带文字水印）发起转码，检查：
# - 任务状态 PROBING → DOWNLOADING → ENCODING → PACKAGING → DONE
# - proceed/{mediaId}/{templateId}/ 产物齐全，master.m3u8 可播
# - 执行中取消能中断 ffmpeg，状态为 CANCELLED
# - transcode.started / completed / failed / cancelled Hook 正常派发
```

## 风险与观察点

- admin 与 API 抢资源：长任务期间观察管理台响应延迟，必要时切回独立 Worker。
- 多副本误配：ADR-0029 规定单实例，编排侧必须保证；代码不做分布式锁。
- 取源走签名 URL：大文件或 CDN 加速域名场景可能比 Worker 直连慢一个数量级，后续可另开 ADR 移植通路测速。
