# ADR-0031：临时运行数据落对象存储（转码日志与状态探测）

- 状态：已接受（2026-12-19，用户决策）
- 日期：2026-12-19
- 关联：ADR-0004（数据库与 ORM）、ADR-0005（对象存储）、ADR-0015（系统设置）、ADR-0017（Worker 部署模式与任务日志）、ADR-0029（管理端本地转码）、spec.md §1 / §5.1 / §13、api.md §1.6 / §1.8

## 背景

1. 需要类似 uptime 的「状态探测」：检查分发端与 Worker 是否可达、记录延迟和历史，并能在管理台开关。Worker 只在常驻轮询模式下探测；HTTP / 异步函数模式下探测请求会拉起按需实例、产生资源开销。用户明确不上 Redis。
2. 转码任务日志目前每 2 秒把 48KB 尾部覆盖写进 `transcode_jobs.log_tail`。长任务会产生持续的大字段更新与 binlog 写放大；日志是诊断数据、非事实源，不应占用数据库。
3. 用户不接受自己写一套数据库增删改查，也评估过现成的 uptime / 日志框架和 S3 数据库方案，结论是本需求数据形状简单（追加样本、单键覆盖心跳、单键覆盖日志），直接复用已有 S3 适配层最合适。

## 决策

### 1. 新增两个内部 S3 分区，引入不使用新组件

```text
{root}/logs/{jobId}.json                              # 任务日志尾部 { seq, tail, updated_at }
{root}/status/heartbeat/worker.json                   # 常驻 Worker 最近心跳 { last_seen, mode }
{root}/status/probe/{delivery|worker}/{YYYY-MM-DDTHH}.json   # 按 UTC 小时分桶的探测样本数组
```

- 不引入 Redis，不新增数据库表，不为状态探测写任何业务表。
- 日志与状态对象只允许 admin / worker 读写；delivery 的只读账号不扩到这两个前缀。
- 对象存储故障时，日志 / 心跳 / 样本写入按 best-effort 处理，不阻断转码与业务请求；管理端读取失败按暂无数据处理，下一轮自愈。

### 2. 转码日志迁 S3

- `packages/transcode-runner/src/log-store.ts`：每任务一个对象，单写者覆盖写，沿用 48KB 环形尾部 / 每 2s 有变化才写的行为。首次写入前读旧对象续上 `seq`（重试 / 重新认领后版本仍单调，管理端 `after` 游标不回退）。
- worker 与 admin 本机执行器共用同一执行器，日志写入自动切换；`transcode_jobs.log_tail` / `log_seq` 停止写入，旧列保留用于兼容旧任务（expand-contract，不新增迁移）。
- `GET /api/admin/jobs/{id}/logs` 先读 `logs/{jobId}.json`，对象不存在时回退旧任务的数据库列；协议 `{seq, tail}` 不变。
- 删除任务 / 删除媒资级联清理日志对象（尽力删除，失败忽略）；桶生命周期规则可兜底。

### 3. 状态探测开关与探测循环

- 新增系统设置分组 `probe`「探测设置」：`status_probe_enabled`（默认 `false`，env 兜底 `STATUS_PROBE_ENABLED`）与 `status_probe_interval_sec`（默认 `300`，范围 `5–86400` 秒，env 兜底 `STATUS_PROBE_INTERVAL_SEC`）；探测间隔输入框提供预设按钮 `5 分钟 / 30 分钟 / 1 小时 / 6 小时 / 1 天`（对应 `300 / 1800 / 3600 / 21600 / 86400` 秒）；系统设置新增子页 `/settings/probe`「探测设置」，概览页状态探测卡片带「探测设置」超链接跳到该页。开关与间隔复用设置接口的校验、版本冲突与审计。
- 管理端常驻进程内的探测循环按配置的探测间隔运行（默认 300 秒）：启动、设置保存（`probe` / `worker` / `playback` / `storage`）、概览页读取时按最新快照同步；间隔变化时立即重排下一次探测；循环只使用内存中的配置与已创建的存储适配器，不逐轮查数据库。关闭开关后立即停表，不探测、不写对象。
- 探测样本落 `status/probe/`，按小时对象追加；管理端单进程内串行化追加。查询默认最近 24 小时（上限 24 小时）；只保留最近 24 小时的数据，应用每小时清理超过 24 小时的小时对象。
- 管理端新增 `/api/admin/status-probe`（GET 当前状态与历史；POST 立即探测一次），探测内容直接嵌入控制台概览页 `/`「状态探测」卡片（开关、立即探测、刷新、当前状态、延迟、最近探测时间、24 小时可用率、探测历史与探测设置超链接）；探测历史放在对应的分发端 / Worker 状态卡内，lg 及以上卡片左右两列 grid（左 = 服务信息，右 = 探测历史，窄屏上下堆叠）；历史展示最近 24 小时内实际产生的探测样本，不按固定时间槽切分：按时间倒序依次填入格子（左侧标注该行最新样本时间），每行最多 50 格、最多 4 行（共取最近 200 条），样本不足时不补灰色占位，无样本时显示「暂无探测记录」；小方块统一大小，悬停显示时间与结果；不设独立页面。

### 4. 探测对象与判定

- **分发端**：管理端服务端 `fetch {playback_base_url}/healthz`，超时 5 秒；返回 200 且 JSON 满足 `{ status: "ok", app: "delivery" }` 判正常，记录本次请求延迟（ms）。错误码：`not_configured` / `timeout` / `unreachable` / `http_error` / `invalid_response`。只表示管理端能访问到分发端进程，不验证播放链路、数据库或存储。
- **Worker**：仅当 `transcode_executor=worker` 且 `worker_mode=resident` 时支持探测。常驻 Worker 在开关开启时独立定时器每 15 秒覆盖写心跳（与队列轮询 / 长转码解耦）；管理端读心跳，超过 45 秒（3 个心跳周期）未更新判离线，从未收到过心跳标为未知。
- `worker_mode=http|invoked` 不支持 Worker 探测（探测会拉起实例消耗资源），`transcode_executor=admin` 没有独立 Worker；这些模式下状态页只提示「仅常驻轮询模式支持探测 Worker」，不发起任何 Worker 请求，也不记录 Worker 样本。
- 开关关闭时 Worker 心跳循环也不写对象。

### 5. 管理台文案边界

状态页 / 设置页不展示存储位置、对象格式、心跳文件、探测循环等技术细节；只展示状态、延迟、时间、可用率与「仅常驻轮询模式支持探测 Worker」这类硬限制。

## 备选（否决）

- **Redis（含临时日志 / 心跳）**：需要新增常驻有状态组件、凭据、网络打通与监控，和 ADR-0004 / 0008 / 0017 不增加状态组件的取向冲突；本需求写入频率低（默认 300s 一次探测、2s 一次 48KB 日志），S3 足以承担。
- **新建数据库表存探测记录 / 日志**：探测循环会按间隔持续唤醒 serverless 数据库；日志大字段覆盖写带来写放大。与「不占用数据库」的目标相反。
- **Uptime Kuma / Gatus / Prometheus + Grafana 等通用监控框架**：都是独立服务、自带存储和 UI；Uptime Kuma 无稳定的监控项 CRUD HTTP API；Gatus 监控项在配置文件；均无法直接接入 OpenVOD 的开关与 Worker 模式限制，且不支持放 S3。
- **S3 上的嵌入式数据库（SQLite VFS / LanceDB / DuckDB）**：单写者 / 缓存 / 原生依赖 / 分析型写入等限制；admin 与 worker 是不同进程、不同运行时，日志与心跳并发写对象需要单写者约束，直接对象写入更简单可靠。
- **Loki / OpenObserve / ClickHouse 等日志系统**：为一个 48KB 日志尾部与两条探测记录部署完整日志栈过重。

## 参数与常量

| 常量 | 值 | 说明 |
|---|---|---|
| `STATUS_PROBE_INTERVAL_DEFAULT_SEC` | 300 | 探测间隔默认值（系统设置可调） |
| `STATUS_PROBE_INTERVAL_MIN_SEC` / `MAX_SEC` | 5 / 86400 | 探测间隔取值范围（秒） |
| `STATUS_PROBE_WORKER_HEARTBEAT_MS` | 15000 | 常驻 Worker 心跳写入间隔 |
| `STATUS_PROBE_WORKER_OFFLINE_MS` | 45000 | 心跳过期阈值（3 倍心跳间隔） |
| `STATUS_PROBE_HISTORY_RETENTION_HOURS` | 24 | 探测小时对象保留时长 |
| 单小时样本上限 | 2000 | 防止手动探测刷爆对象大小 |

## 实现落点

| 位置 | 改动 |
|---|---|
| `packages/shared/src/index.ts` | 存储分区 `logs` / `status`、对象键、探测常量、设置键 `status_probe_enabled` / `status_probe_interval_sec` |
| `packages/contracts/src/index.ts` | `StatusProbeResponse` 等仅管理端契约 |
| `packages/transcode-runner/src/log-store.ts` | S3 日志对象读写、seq 续号、删除 |
| `packages/transcode-runner/src/runner.ts` | 日志写入改用 S3 日志写入器 |
| `apps/admin/src/lib/transcode.ts` | 日志读取优先 S3、旧任务回退 DB；删除任务清理日志对象 |
| `apps/admin/src/lib/media.ts` | 删除媒资级联清理任务日志对象 |
| `apps/worker/src/status-heartbeat.ts` | 常驻 Worker 心跳定时器 |
| `apps/admin/src/lib/status-probe.ts` | fetch 探测、心跳判定、S3 历史读写、视图拼装 |
| `apps/admin/src/lib/status-probe-runner.ts` | 管理端探测循环与配置同步 |
| `apps/admin/src/app/api/admin/status-probe/route.ts` | GET / POST 状态探测接口 |
| `apps/admin/src/components/StatusProbePanel.tsx` | 状态探测卡片（嵌入概览页）与开关 / 立即探测 / 探测设置链接 |
| `apps/admin/src/components/DashboardOverview.tsx` | 概览页嵌入状态探测卡片 |
| `apps/admin/src/app/(console)/settings/probe/page.tsx` | 系统设置「探测设置」子页 |
| `apps/admin/src/components/ConsoleShell.tsx` | 系统设置二级菜单「探测设置」 |
| `apps/admin/src/lib/settings.ts` / `settings-fields.ts` / `settings/route.ts` | 开关与间隔校验、快照字段、设置保存后同步探测循环 |
| `apps/admin/src/instrumentation.ts` | 启动时同步探测循环 |

## 后果与风险

- 状态页的口径是「管理端视角的进程可达性」：分发端通过 `/healthz` 判断，不覆盖播放链路与依赖；Worker 通过心跳判断，不保证任务能正常领取（数据库或存储异常时心跳仍可能正常）。
- S3 不可用时日志与探测样本会丢失尾部 / 当前窗口，但不影响转码主流程和播放。
- 探测历史由管理端单写者追加，v1 按单管理端实例部署假设；多实例会存在同小时对象互相覆盖，后续如要多实例需改为按实例分键或加锁。
- `transcode_jobs.log_tail` / `log_seq` 保留为兼容旧任务，后续可在确认无旧任务读取后通过 expand-contract 清理。
- 概览页状态探测卡片的 S3 读取在页面打开期间每 15 秒轮询一次、历史按小时对象读取；不访问数据库业务表（会话校验除外）。探测间隔调整从设置保存后的下一轮生效（当轮正在探测则按新间隔重排）。
