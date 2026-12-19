# 转码任务时间线规范（2026-12-19）

把 `/jobs` 从「只显示状态标签」改成「阶段时间线」：每个任务实时展示各阶段流向与耗时，可展开查看阶段明细与日志（已完成 / 失败 / 已取消的任务同样可展开）。日志继续沿用 ADR-0031 的对象存储方案。

## 非目标

- 不改任务状态机、认领 / 租约 / 取消 / 重启 / 删除语义。
- 不改日志内容、写入节奏与存储方案（沿用 ADR-0031：日志尾部写对象存储 `logs/{jobId}.json`，旧任务回退数据库列）。
- 不改分发端，不新增 Go 契约与生成物。
- 不引入新依赖：`react-av-timeline` 已在 `apps/admin` 依赖中，预览时间轴已在使用。

## 数据基础：阶段时间戳

`transcode_jobs` 新增四个可空时间列（MySQL / SQLite 两份 schema 逐字一致）：

| 列 | 含义 |
|---|---|
| `probing_at` | 进入探测（PROBING）的时间 |
| `downloading_at` | 进入拉取源片（DOWNLOADING）的时间 |
| `encoding_at` | 进入转码（ENCODING）的时间 |
| `packaging_at` | 进入封装上传（PACKAGING）的时间 |

写入规则：

- **认领**（`claim` / `claimById`）：状态置 `PROBING` 时写 `probing_at = now`，同时清空四列（清掉上一轮重派残留，时间线只展示最新一轮）。
- **阶段推进**（Worker / 管理端本机执行器共用的 `setStatus`）：进入 `DOWNLOADING` / `ENCODING` / `PACKAGING` 时写对应列 = now，其余状态不写。
- **终态**（`DONE` / `FAILED` / `CANCELLED`）：末段终点统一取 `finished_at`，四列不动。
- **重启**：`FAILED` / `CANCELLED` → `QUEUED` 时清空 `started_at` / `finished_at` 与四列。
- **旧任务**（四列全为空）：不编造分段，读取层退化为单段「执行」（`started_at` → `finished_at`）。
- **迁移**：expand 迁移，只加列不改旧数据；MySQL 新增 `20261219120000_job_stage_timestamps`，SQLite 靠 `db push`。

## 时间线模型

阶段顺序固定为：

```text
探测源信息 → 拉取原片 → 转码中 → 上传封装 → 完成 / 失败 / 已取消
```

- **原点**：不含排队等待；从开始处理算起，取首个已开始阶段（`probing_at`，缺失回退 `started_at`）为起点。排队中的任务时间线为空，展示「尚未开始」。
- **每段起点**：按上表取时间戳；`PROBING` 缺失时回退 `started_at`（兼容刚升级的在途任务）。
- **每段终点**：下一段起点；末段终点取 `finished_at`。
- **进行中**：末段终点取本地当前时间 `now`，每秒重算（纯本地时钟，不发请求；状态变化仍由现有 SSE 快照驱动）。
- **阶段耗时**：`max(0, 终点 - 起点)`，时钟偏差或脏数据不出现负时长。
- **进度**：沿用 `progress`（仅 `DOWNLOADING` / `ENCODING` 有值），只标在当前阶段片段文案上。
- **片段文案**：完成段为「阶段名 + 耗时」（如 `拉取原片 2 s`）；进行中段为「阶段名 + 已耗时」（有进度时追加 `· 45%`，如 `转码中 30 s · 45%`）。
- **终态**：不追加零时长片段；末段颜色区分成功 / 失败 / 已取消，终态标签与 `last_error` 在详情中展示。
- **未进入的阶段**：不渲染片段。

## 页面设计（`/jobs`）

保留现有能力：SSE 实时快照与连接状态、刷新、勾选终结态任务批量删除、行内取消 / 重启 / 删除、分页、表体限高、每秒重算耗时。

### 列表

- 列：任务 ID（纯文本，不加 code / tag 样式）、媒资（ID + 展示名）、模板名（表头支持按模板筛选，含「—」空模板）、状态标签（保留「取消中」「中断」提示；失败时悬停可看失败原因；表头支持按状态筛选）、耗时、创建时间、操作；列宽收紧，桌面一屏内展示完整，不出现横向滚动条。
- 时间线**不作为表格列**：只在展开某一行后展示（见下）。
- 去掉独立「进度」列（进度并入展开后的当前阶段片段文案）与操作列「日志」按钮。

### 展开行

- **默认展开正在进行的任务**（每个进行中的任务自动展开一次；用户手动收起后不再被 SSE 刷新反复拉开；任务重启后再次变成进行中时重新展开）。
- 所有状态的任务（含已完成 / 失败 / 已取消）都可以手动展开。
- 展开内容自上而下（整块作为该行详情，不再另开抽屉）：
  1. **详情摘要**：完整任务 ID、模板、尝试次数、创建 / 开始 / 完成时间、失败原因（有则展示）。
  2. **时间线**：`react-av-timeline` 的 `TraceWaterfall`（`layout="lanes"`），**每个阶段独占一行、垂直铺开**（探测源信息 / 拉取原片 / 转码中 / 上传封装，不含排队等待；排队中任务显示「尚未开始」），行内条形按该阶段起止时间定位并展示耗时，进行中实时增长，已终结静态；高度随阶段行数自适应；**不同阶段使用不同颜色**（探测紫、拉取蓝、转码橙、封装青；失败 / 取消用错误色 / 弱化色）；容器配色取 antd token 注入 `--wf-*`，跟随浅色 / 深色切换。
  3. **阶段流向**：按顺序列出每个已进入的阶段（名称、开始时间、耗时、进行中进度）与最终结果（完成 / 失败 / 已取消、结束时间）。
  4. **日志**：内联放在下方（不再使用右侧抽屉，删除「日志」按钮与抽屉组件）。
- 时间线组件配置：关闭搜索 / 内置缩放按钮 / 详情浮层、游标跟随末端；刻度按秒 / 分 / 时显示。
- **缩放与位置**：展开的时间线上方提供「缩放」slider（1x–8x，步进 0.5x），使用组件原生 `zoom`；1x 贴合容器宽度，大于 1x 画布变宽，滚动容器 `overflow: auto`（不隐藏），可横向拖动滚动条 / 滚轮查看任意位置。滚动容器高度预留横向滚动条空间，避免滚动条切换引发纵向溢出与反复闪烁。

## 日志展示

沿用 ADR-0031 与现有 `GET /api/admin/jobs/{id}/logs?after=<seq>` 协议（`{seq, tail}`）：

- 服务端优先读对象存储 `logs/{jobId}.json`（48KB 环形尾部），旧任务对象不存在时回退 `transcode_jobs.log_tail` / `log_seq`。
- 展开行时立即拉一次（`after=0`）；任务未终结时按 1.5s 增量轮询（`seq` 未变返回 `tail: null`，不重传文本）；任务终结或收起即停。
- 展开再收起不保留后台请求。
- 日志区只展示日志文本与加载 / 错误 / 空状态（空状态如「暂无日志」）；贴底时自动跟随最新，用户上翻后不强行拉回。
- 删除任务时日志对象的清理逻辑不变（ADR-0031）。

### 文案约束

界面不出现存储位置、对象格式、缓存、接口、轮询间隔、生效范围等技术细节；不展示实现说明。

## API 与契约

- `TranscodeJobDTO`（`packages/contracts/src/index.ts`，仅管理端消费）新增四个可空 ISO 时间字段：`probing_at`、`downloading_at`、`encoding_at`、`packaging_at`。
- `GET /api/admin/jobs` 列表与 SSE `event: jobs` 全量快照随 DTO 返回；列表查询的显式 select 加入四列；SSE 指纹基于整份快照 JSON，新字段自动生效。
- `TranscodeJobDTO` 不在 `gen-json.ts` 清单内，不生成 Go struct，分发端不消费；`bun run contracts` 产物不变。
- 更新 `docs/vod/api.md` 的 `/api/admin/jobs` 任务字段说明；`docs/vod/spec.md` §2.1 / §3.2 / §5.1 与 ADR-0008 修订记录同步补充。

## 实现落点

| 位置 | 改动 |
|---|---|
| `packages/db/prisma/{mysql,sqlite}/schema.*.prisma` + `migrations/20261219120000_job_stage_timestamps/` | 新增四列与 expand 迁移 |
| `packages/transcode-runner/src/job-store.ts` | 认领写 `probing_at` 并清四列；`setStatus` 按阶段写对应列 |
| `apps/admin/src/lib/transcode.ts` | 重启清四列；`JobRow` / `toDto` / 列表 select 补四列 |
| `packages/contracts/src/index.ts` | `TranscodeJobDTO` 新增四个时间字段 |
| `apps/admin/src/lib/job-timeline.ts` | 时间线模型纯函数：阶段分段、耗时、实时延展、进度、旧任务兼容 |
| `apps/admin/src/components/JobTimeline.tsx` | `TraceWaterfall` 封装（行内 / 详细两种形态、主题变量、刻度） |
| `apps/admin/src/components/JobLogPanel.tsx` | 内联日志面板（替代 `JobLogDrawer.tsx`，沿用增量拉取逻辑） |
| `apps/admin/src/components/JobDetail.tsx` | 展开行：详情摘要 + 详细时间线 + 阶段流向 + 日志 |
| `apps/admin/src/components/JobsManager.tsx` | 展开行（默认展开进行中任务）、移除日志抽屉与按钮 |
| `docs/vod/spec.md` / `api.md` / `decisions/0008-transcoding-pipeline.md` | 文档同步 |

## 测试与验收

单测：

- `job-timeline`：进行中多阶段与 `now` 实时延展（不含排队等待）、完成 / 失败 / 取消、排队中时间线为空、旧任务退化、进度只落在当前阶段、脏时间戳不出负值。
- `job-store`：阶段时间戳映射（`PROBING` / `DOWNLOADING` / `ENCODING` / `PACKAGING` 各写对应列，终态与未知状态返回空补丁）。
- 现有 `bun test` 与 Go 测试保持通过。

手工验收：

1. 发起转码：任务页时间线随「排队等待 → 探测源信息 → 拉取原片 → 转码中 → 上传封装」推进，进行中阶段耗时实时增长，拉取 / 转码片段显示进度百分比。
2. 取消执行中任务：时间线停在取消时刻并标「已取消」；失败任务标「失败」且详情显示失败原因；完成后时间线静态保留各阶段耗时。
3. 展开任意任务（含已完成）：能看到详细时间线、阶段流向与下方日志；收起后后台不再请求。
4. 旧任务（无阶段时间戳）显示「排队等待 + 执行」两段，页面正常。
5. 取消 / 重启 / 批量删除 / 分页 / SSE 断线重连不受影响。

## 风险与兼容

- 旧任务没有阶段时间戳，只能展示单段执行；新任务产生后才有完整分段。
- Worker 崩溃重派：重新认领清空四列并重新计时，时间线展示最新一轮。
- 每页 20 行各渲染一个单轨 `TraceWaterfall`：仅存在进行中任务时每秒重渲染，已终结任务不重渲染。
- 本地时钟与服务端时钟有偏差时按 0 兜底，不出现负时长。
