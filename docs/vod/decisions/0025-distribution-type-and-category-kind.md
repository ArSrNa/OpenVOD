# ADR-0025：分发类型策略与分类按类型拆树

- 状态：已接受（2026-11-28 用户拍板）
- 日期：2026-11-28
- 关联：ADR-0016（分类与自定义元数据）、ADR-0022（用户级分发策略）、ADR-0023（音频媒资）、ADR-0024（字幕格式与歌词）

## 背景

1. ADR-0022 的 `users.distribution_policy` 已有「允许播放范围（分类 / 媒资 ID）」「列表开关」「产物模板白名单」「字幕开关」四组，但没有媒资类型维度。
2. 新增音频媒资后，用户要求同一个账号能只播视频或只播音频；只选了视频的用户，分发端不允许获取音频，反之亦然。
3. 现有 `media_categories` 是一棵无限层级树，系统默认分类「其他」只有一条（`is_system`）。视频与音频共用时：同级同名冲突（两边都想要「音乐」）、默认分类把两类混在一起、按分类授权会误放另一类媒资。

## 决策

### 1. 分发策略新增媒资类型白名单

- `distribution_policy` 增加 `media_types: ("video" | "audio")[]`：
  - 缺省 / `NULL` 策略 / 非法值 → `["video","audio"]`，与升级前行为逐字一致；
  - 显式空数组 `[]` → 不可播任何媒资（与 `list_scope` 的 `categories` / `media` 空集合口径一致）；
  - 表单强制至少选一项，提交空数组返回 400。
- 管理端用户管理在独立的「分发策略」弹窗里新增一项**「允许播放范围（媒资类型）」**，多选 视频 / 音频；与原有 `list_scope`（分类 / 指定媒资）叠加取交集，不是替代关系。
- `GET /api/admin/distribution-options` 返回分类树时带上 `kind`，表单按当前类型过滤候选。

### 2. 分发端逐层强制

| 位置 | 判定 |
|---|---|
| `GET /v1/media` | 先按 `media_type ∈ media_types` 过滤，再按 `list_scope` 过滤 |
| `GET /v1/media/{id}` | 类型不在白名单 → `404 not_found`（不泄露存在性） |
| `POST /v1/media/{id}/play` | 同上 404 |
| 清单 / 子清单 / 密钥 | token 带 `mid`，按该媒资的 `media_type` 查策略判定；不在白名单 → 403 |
| 字幕 `.vtt` / 歌词 `.ttml` | 同上 |

- token 载荷**不携带** `media_type`：由服务端按 `mid` 点查 `media` 行取（与 ADR-0022 的「按用户行实时判定」同口径），避免策略收紧后旧 token 仍能绕过。
- 分发端 `store` 读模型补 `media.media_type`；`ListReady` / `MediaByID` 带上该列。
- 并发上限、产物模板白名单、字幕 / 歌词开关的既有语义不变。

### 3. 分类按类型拆成两棵树

- `media_categories` 增加 `kind`（`MediaCategoryKind` 枚举 `VIDEO | AUDIO`，默认 `VIDEO`）：
  - 唯一约束从 `(parentId, name)` 改为 `(kind, parentId, name)`，两个类型下可以各有一个「音乐」；
  - 父子关系必须在同一 `kind` 内，跨类型挂子分类返回 400；
  - 系统默认分类「其他」**每个 kind 各一条**：视频沿用现有固定 ID `cother00000000000000000`，音频新增固定 ID `caudio000000000000000`；`isSystem` 仍是「不可删除」，语义变为「本类型下不可删除」。
- `media.category_id` 外键不变；写入时校验 `category.kind === media.media_type`，不一致返回 400。历史数据（全为 VIDEO）在迁移中一并置为 `VIDEO`。
- 管理端分类页增加类型切换（默认视频），列表 / 下拉按 `kind` 过滤；删除分类时媒资迁入**同类型**的默认分类「其他」，并刷新自定义元数据投影。
- `loadCategoryLookup` / `buildCategoryLookup` / `ensureDefaultCategory` / 分发端分类闭包全部按 `kind` 过滤；`mode=categories` 的播放范围只在本类型的树内取子孙。

### 4. 迁移

- 两份 Prisma schema 同步（`task db:parity`）。
- MySQL expand 迁移：加 `media.media_type`、`transcode_templates.kind`、`media_categories.kind`（均带默认）；加 `media_lyrics` 表；调整 `media_categories` 唯一索引；插入音频默认分类行。既有行全部落到 VIDEO，行为不变。
- SQLite 走 `db push`，`ensureDefaultCategory()` 幂等补齐两条默认分类。

## 理由

- **白名单而非黑名单**：与 ADR-0022 的 `template_ids`、`list_scope` 同构；缺省最宽松，既有用例不变。
- **服务端按 `mid` 查类型，不写进 token**：策略改动立刻生效；token 已绑定 `mid`，增加 `mt` 字段只会带来签名的跨语言向量改动，没有收益。
- **分类拆 kind 而非新建 `audio_categories` 表**：分类树、闭包查询、投影刷新、CRUD、审计都已存在，加一列比复制一整套逻辑省事；两个类型互不影响，也符合用户对「分发类型」的隔离要求。

## 后果与风险

- 策略 JSON 结构增加一个数组字段；`parseDistributionPolicy` 与 `DistributionPolicy` zod schema 都要处理缺省 / 脏值，读路径一律降级为最宽松。
- 分类唯一约束变更需要先删旧索引再建新索引，MySQL 迁移须在空窗口执行；SQLite `db push` 会重建表，本地开发库需注意外键检查。
- 用户表单里「允许播放范围」有两个口径（媒资类型、分类 / 媒资 ID），文案必须区分清楚，否则管理员会以为两者互斥。
- 未设置分类的音频媒资回退到音频默认分类「其他」；`category_id IS NULL` 的历史行仍按视频默认分类处理。

## 备选方案（未采用）

1. **`media_types` 编进 JWT**：改策略要等 token 过期（默认 24h），与「改完下一个请求生效」冲突，否决。
2. **只在新用户上生效**：老用户可播音频会造成越权，否决。
3. **视频音频共用一棵分类树，靠命名区分**：同级重名冲突、默认分类混装、按分类授权串类型，否决。
4. **新建 `audio_categories` 表**：隔离最彻底，但要复制树查询、闭包、投影刷新与 CRUD，收益不成比例，否决。
