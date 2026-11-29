# 用户级分发策略 — 设计稿（ISSUE #66）

- 日期：2026-11-17（2026-11-26 更新）
- 状态：**已实现（2026-11-26）**；语义以此为准，实现位置见 §7.0
- 决策源：[ADR-0022](./decisions/0022-user-distribution-policy.md)；关联 spec.md §2.1.1 / §6.3 / §7.5、ADR-0007 / ADR-0010 / ADR-0011 / ADR-0016 / ADR-0021
- 用法：§3~§6 是权威规则，契约与表结构按 §7 落地，实现完成后回填 intent.md 状态行

---

## 0. 2026-11-26 更新（用户复述确认）

范围与 §3.2 一致，四项都在管理台「用户管理 → 分发策略」里配：

| 设置 | 口径 |
|---|---|
| 允许播放范围 | 指定分类（含子孙）/ 指定媒资 / 全部 / 一条都不给 |
| 允许获取列表 | 开 = 按播放范围展示列表；关 = 不返回列表，但范围内媒资仍可按 ID 播放 |
| 并发数 / 并发模式 | 在用户弹窗的「分发策略」Tab 里配（与基础信息分 Tab，保存时一次提交） |
| 允许播放的转码产物 | 从转码模板取白名单（空 = 不限制） |
| 字幕可访问性 | 可拿 / 不可拿两态（暂定） |
| 未转码原文件（ADR-0026） | 关 = 不开放；开 = 原视频 / 原音频作为独立「清晰度」`original`，走签名地址直出 |

之所以由管理端配：分发端登录靠 JWT，`sub` 就是播放端用户，策略挂用户即可「改完下一个请求生效」，不需要编进 token（§2）。

SDK 侧只消费结果，不感知配置，行为约定见 §9；SDK 文档同步在 [player-sdk-intent.md](./player-sdk-intent.md) 与 [player-sdk-spec.md](./player-sdk-spec.md) §6 / §7 / §8。

§6 的 A–J 已于 2026-11-26 拍板（全部按建议），结论见 §6。

## 1. 一句话

在管理台「用户管理」为每个播放端用户配一份**分发策略**——能播哪些媒资（分类 / 指定媒资 / 全部 / 一条不给）、能不能获取列表、能放哪几套转码产物、能不能拿字幕——由**分发端强制**，管理端只负责配置。并发上限仍归编辑用户。

## 2. 为什么放在用户上

- 分发端登录发 ES256 JWT，`sub` 就是播放端用户（ADR-0007）。SDK 侧「某个账号能看到什么」本质上就是「这个用户能拿到什么」。
- 策略存在 `users` 行上，分发端每次请求按行判定：
  - 改策略**下一个请求就生效**，不需要重签 JWT（JWT 默认 24h，编进 token 会滞后一整天）；
  - `play` / 列表 / 详情本来就要读 `users` 行，不新增往返；
  - 受限 DB 账号（ADR-0011）已经对 `users` 有只读权限，不需要新增授权。
- 与 ADR-0021 的分工：`media.product_settings` 管「这个媒资给播放端看哪几套产物」，用户策略管「这个用户能拿哪几套」——**只收窄、不放开**。

## 3. 数据模型

### 3.1 `users` 新增列（expand 迁移，只加不改）

| 列 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `distribution_policy` | JSON / TEXT，可空 | `NULL` | 策略本体，见 3.2 |
| `concurrency_mode` | string，非空 | `limit` | `limit` = 取 `max_concurrent_sessions` 列值；`unlimited` = 不限（列值保留但不生效） |

双方言 schema 逐字一致（`task db:parity`）；MySQL 走 expand 迁移，SQLite 走 `db push`（ADR-0004）。

### 3.2 策略 JSON

```jsonc
{
  "list_scope": {
    "mode": "all",              // all | categories | media | none
    "category_ids": ["cmue…"],  // 仅 mode=categories 时生效，含子孙分类
    "media_ids": ["m…"]         // 仅 mode=media 时生效，按 ID 精确匹配
  },
  "allow_list": true,            // true | false；false = 不返回列表，但仍可播放
  "template_ids": null,          // null 或 [] = 不限制；非空 = 转码模板白名单
  "subtitles": true,             // true | false
  "allow_original": false        // ADR-0026：缺省 false = 不开放原文件
}
```

归一化与缺省（读路径容错，脏数据一律降级为最宽松，绝不让播放因策略解析失败而中断）：

| 情形 | 归一化结果 |
|---|---|
| 列为 `NULL` / 空串 / 非法 JSON / 非对象 | `{ mode: "all", template_ids: null, subtitles: true }` |
| `list_scope` 缺失或 `mode` 非法 | `mode: "all"` |
| `mode = "all"` / `"none"` | 忽略 `category_ids` / `media_ids` |
| `mode = "categories"` 且 `category_ids` 为空 | **等价于 `none`**（不可播任何媒资；表单禁止保存此组合，读路径仍容错） |
| `mode = "media"` 且 `media_ids` 为空 | 同上，等价于 `none` |
| `allow_list` 缺失 / 非布尔 | 按 `true` 处理 |
| `template_ids` 非数组 / 含非字符串 | 丢弃非法项；结果为空 → 视为不限制 |
| `subtitles` 非布尔 | 按 `true` 处理 |
| `allow_original` 缺失 / 非布尔 | 按 `false` 处理 |

除 `allow_original` 外默认值全部是最宽松，所以「升级代码」本身不改变任何用户的可播内容。原文件是新增权限，缺省关闭。

## 4. 生效规则（分发端逐层）

| 层 | 行为 | 失败 / 命中表现 |
|---|---|---|
| `GET /v1/media` | `allow_list=true` 时只返回播放范围内媒资 | `allow_list=false` 或 `mode=none` → `200 {items: [], next_cursor: null}`（空列表是正常语义，不报错） |
| `GET /v1/media/{id}` | 播放范围外 | `404 not_found`「媒资不存在」（不泄露存在性）；不受 `allow_list` 影响 |
| `POST /v1/media/{id}/play` | 播放范围外 → 404；范围内但**没有任何允许的产物** → 403 | `403 forbidden`，code `template_not_allowed`；不受 `allow_list` 影响 |
| 清单 / 子清单 / 密钥 | 签名 token 里的 `tpl` 必须命中策略 | `403 forbidden`（`template_not_allowed`）；`tpl=""`（旧布局）在 `template_ids` 非空时一律拒绝 |
| `.vtt` 字幕 | `subtitles=false` | `403 forbidden`，code `subtitle_not_allowed`；`play` 不再下发轨道的 `url`（`subtitles[]` 仍返回轨道元信息，`url` 为空字符串），播放端因此不提供字幕菜单 |
| 未转码原文件（ADR-0026） | `allow_original=false` 或媒资无 `source_key` | `403 template_not_allowed` / `404 not_found`；打开后 `play` 多一项 `templates[].id="original"`，`manifest_url` 指向签名原文件地址 |

补充规则：

1. **列表里出现的媒资必须放得了**：`/v1/media` 过滤时同步剔除「范围内但无任何允许产物」的媒资（判定 = `proceed/{id}/` 下模板子树 ∩ 展示白名单 ∩ 用户模板策略 ≠ ∅）。代价是一次前缀列举，见 §5。
2. **默认产物被策略排除时**：按 ADR-0021 的优先级链继续找下一个允许的候选（媒资级默认 → 全局默认 → 排序首项，均在允许集合内），全部不允许才 403。
3. **`templates[]` 只列允许项**：`play` 返回的清晰度列表 = 展示白名单 ∩ 用户模板策略；被策略排除的产物**不能**用显式 `template_id` 播放（与 ADR-0021「展示 ≠ 鉴权」的关键差异：展示设置不承担鉴权，用户策略承担）。
4. **分类取子树并集**：`mode=categories` 时，选中分类及其全部子孙下的媒资可播（与 §8.1 列表筛选口径一致；历史空分类的媒资归默认分类「其他」，按「其他」判定即可）；`mode=media` 按 `media_ids` 精确匹配，忽略分类。
5. **引用被删**：读路径忽略失效 ID。`mode=categories` / `mode=media` 集合清空 → 不可播任何媒资（列表空）；`template_ids` 失效项清空 → 不限制。**刻意不对称**：播放范围写错最多是「看不到」，模板白名单写错不能反手放开。
6. **并发**：新建会话前判定——`concurrency_mode=unlimited` 或 `max_concurrent_sessions=0` → 不检查；否则 `CountActiveSessions ≥ 上限` → `409 session_limit`。复用已有会话（幂等分支）不受影响。
7. **封禁 / 重置口令**：`status` 与吊销语义不变（ADR-0007），策略不参与。
8. **原文件（ADR-0026）**：`allow_original=true` 时原文件按独立产物处理，不受 `template_ids` 约束；`play` 指定 `template_id="original"` 拿到签名原文件地址。未转码但有原文件的媒资也进入列表、详情 `playable=true`；端点每次按会话反查用户策略，策略关闭后立即 403。签名 URL 的有效期与分片口径一致，字节不经过分发端。

## 5. 并发校验的顺序与成本

`play` 目前的顺序是：读媒资 → 选模板 → 建 / 复用会话 → 签 manifest token → 签字幕 URL。新策略插入位置：

```
读 users（策略 + 并发）→ 读媒资 → 播放范围判定（404）→ 选模板（展示 ∩ 用户策略）→
允许集合为空（403）→ 并发校验 → 建 / 复用会话 → manifest token → 字幕（subtitles=false 则不下发 url）
```

成本：

- `play` 多读一次 `users` 行——当前是在「需要新建会话」时才读，改为入口处读一次（点查，毫秒级）；
- `/v1/media` 多一次 `proceed/` 前缀列举（只对**策略受限**的用户做；策略为默认的用户走原路径，零新增成本）；
- 清单 / 密钥 / 字幕的 `tpl` 校验按 `users` 行实时判定（点查，与 `play` 同一行数据），不依赖 30s 配置副本——否则「改完下一请求生效」会有 30s 空窗，旧链接仍可播放。

## 6. 已定（2026-11-26 用户拍板，全部按建议）

| # | 问题 | 结论 |
|---|---|---|
| A | `mode=categories` 是「选中分类及其子孙」还是「仅这些分类本身」 | **含子孙**（与列表筛选一致，运营心智统一） |
| B | 列表范围是否也要管 `/v1/media/{id}` 详情与海报 URL | **管**。详情 404；海报 URL 只随列表 / 详情响应下发，范围外即拿不到，不单独签发 |
| C | `subtitles=false` 时 `play` 的 `subtitles[]` 返回空数组还是带 `url:""` 的轨道 | **带 `url:""` 的轨道**（播放端能显示「本账号无字幕」而不是猜），SDK 侧过滤空 `url` 轨道 |
| D | 「一套产物都不给」是否要显式模式 | **v1 不做**；要「不给播」用列表范围 `none` |
| E | 策略变更是否强制吊销该用户会话 | **不吊销**（下一个请求即按新策略判定；吊销会打断正在看的人） |
| F | 是否需要「策略模板 / 分组」以便批量套用 | **v1 不做**，逐用户配置 |
| G | `list_scope` 是否支持按标签 | **不支持标签**（标签未实体化，ADR-0016）；2026-11-27 补 `mode=media` 按媒资 ID 精确指定 |
| H | 新建用户时能否直接配策略 | **能**，新建与编辑共用同一份表单与字段校验，避免「建完再改一次」 |
| I | 用户列表是否显示策略摘要 | **显示**（列表范围 / 模板数 / 字幕开关 / 并发模式），否则看不出谁被限制 |
| J | 受限用户拉列表时是否额外探测产物 | **做**，只对策略受限用户列举 `proceed/` 前缀（§5），默认用户零新增成本 |
| K | 列表可见性与播放范围是否拆分 | **拆分**：`allow_list` 独立开关，关闭后可按 ID 播放但不返回列表（2026-11-27） |
| L | 指定媒资怎么选 | 管理端弹窗列出媒资（封面 / 名称 / ID）多选，写入 `list_scope.media_ids`（2026-11-27） |

## 7. 落地清单

### 7.0 实现位置（2026-11-26）

| 层 | 文件 |
|---|---|
| 数据 | 两份 schema 的 `users.concurrency_mode` / `distribution_policy`；迁移 `packages/db/prisma/migrations/20261126120000_user_distribution_policy` |
| 契约 | `packages/contracts`（`DistributionPolicy` / `UserDTO` / `CreateUserRequest` / `UpdateUserRequest` / `DistributionOptionsResponse`）、`@openvod/shared ERROR_CODES`、Go `internal/contracts/ErrorEnvelope.go`；用户组不进 Go 生成清单 |
| 分发端 | `internal/server/distribution_policy.go`（解析 / 分类闭包 / 模板判定）、`server.go`（`userScope` / `mediaHasAllowedProduct` / `templateAllowedForSession`）、`internal/store`（users 两列、`media.category_id`、`media_categories`、`SessionUserPolicy`） |
| 管理端 | `src/lib/users.ts`、`/api/admin/users`、`/api/admin/distribution-options`（含媒资精简清单）、`UsersManager.tsx`（分发策略独立弹窗 + 媒资选择弹窗） |
| 测试 | `distribution_policy_test.go`、`store_sqlite_test.go`、`apps/admin/test/users.test.ts` |

### 7.1 数据层

- `packages/db/prisma/{mysql,sqlite}` 两份 schema 同步：`users.distribution_policy`（Json?）、`users.concurrency_mode`（String @default("limit")）；`task db:parity` 必过；
- 迁移（MySQL）`2026xxxx_users_distribution_policy`：只加列、带默认，既有行不受影响；`task db:generate` 后跑 `task db:push`（SQLite）；
- 分发端 `internal/store`：`User` 读模型补两列（`UserByUsername` / `UserByID`）。

### 7.2 契约

- `packages/contracts`：`DistributionPolicySchema`（判别联合 + 归一化前置处理）、`UserDTO.distribution_policy` / `concurrency_mode`、`CreateUserRequest` / `UpdateUserRequest` 各增可选字段（新建即可配策略，§6 H）、`DistributionOptionsResponse`（分类树扁平行 + 转码模板列表）；
- 新增错误码 `template_not_allowed` / `subtitle_not_allowed` 到 `@openvod/shared ERROR_CODES`，Go `internal/contracts` 手工对齐；
- **不进 Go 生成清单**：策略 DTO 仅管理端消费（与用户组同规则，spec.md §7.8）；分发端在 Go 侧手写解析 + 单测。

### 7.3 分发端（`apps/delivery`）

- `internal/server/distribution_policy.go`：策略解析 / 归一化 / 分类集合判定（纯函数，配单测表）；
- `handleMediaList`：策略受限时走「列举 + 探测允许产物」的过滤分支；
- `handleMediaDetail`：范围判定；
- `handlePlay`：范围判定 → 模板候选收窄 → 空集合 403 → 并发按 `concurrency_mode` 判定 → 字幕按 `subtitles` 决定是否签 URL；
- `handleManifestMaster` / `handleManifestVariant` / `handleKey`：校验 token 的 `tpl` 命中策略；
- `handleSubtitle`：`subtitles=false` → 403；
- `internal/store`：`ListReady` 多取 `category_id`（分类判定用）。

### 7.4 管理端（`apps/admin`）

- `apps/admin/src/lib/users.ts`：DTO 映射与更新逻辑新增两字段（`distribution_policy` 传 `null` = 恢复默认）；
- `PATCH /api/admin/users/{id}` 审 extended：detail 带策略摘要（分类 ID 列表 / 模板数 / 字幕开关 / 并发模式）；
- 新增 `GET /api/admin/distribution-options`：分类树（含路径）、转码模板列表（id / name），供表单选择，只读；
- `UsersManager.tsx`：新增「分发策略」抽屉 / 弹窗——列表范围（全部 / 指定分类多选 TreeSelect / 不允许任何媒资三态）、允许播放的转码产物（多选，空 = 全部）、字幕可访问性（开关）、并发（不限 / 上限数值）；选项来自 `/api/admin/distribution-options`，已删除的分类 / 模板不会出现在候选里；
- **新建用户即带策略**（§6 H）：新建弹窗复用同一份策略表单，`POST /api/admin/users` 接受同样字段；
- **列表摘要列**（§6 I）：用户列表显示列表范围 / 模板数 / 字幕开关 / 并发模式，受限用户可直接看出来，不用逐个点开。

### 7.5 文档回填（实现完成后）

- `docs/vod/intent.md`「用户管理」段落补「分发策略」与其实现状态行；
- `docs/vod/spec.md` §2.1.1 补策略规则、§6.3 补「用户策略收窄」、§7.5 补字幕两态；
- `docs/vod/api.md` §1.7 补字段与新端点、§2.1 / §2.2 补过滤与错误码、§3.2 补审计 detail、§3.3 划掉相应未实现项；
- `docs/vod/README.md` ADR 索引补 ADR-0022（状态改「已接受」）。

## 8. 验收

1. 默认用户（策略 `NULL`）：列表 / 播放 / 字幕行为与现在**逐字一致**（回归测试重点）；
2. `mode=none`：列表 `200` 空数组；猜 ID 调详情 / play → `404`；已签发的旧清单 token 请求 → 403；
3. `mode=categories`（父分类）：该分类及子孙媒资可见，兄弟分类不可见；分类删除后集合清空 → 列表空且不报错；
4. 模板白名单：`play` 的 `templates[]` 只剩允许项；显式请求被排除的 `template_id` → `403 template_not_allowed`；改白名单后旧清单链接立即 403；
5. 字幕关闭：`play` 的 `subtitles[].url` 为空、`.vtt` 直连 → `403 subtitle_not_allowed`；
6. 并发：`concurrency_mode=unlimited` 时列值不生效；`limit` 时超限 `409 session_limit`；
7. 策略写坏（非法 JSON / 失效分类 ID）：播放不中断，按 §3.2 归一化降级；
8. 新建用户时直接配策略，列表 / 详情响应即带该策略；用户列表能看到策略摘要；
9. `task db:parity`、`bun test`、`go -C apps/delivery test ./...`、CI 门禁全绿。

## 9. SDK 侧影响（2026-11-26 补充）

SDK 不知道自己被配了什么策略，也不做客户端过滤——只看服务端返回，结果原样透出。

| 场景 | 观察结果 | SDK / 宿主处理 |
|---|---|---|
| 列表范围 `none` | `GET /v1/media` → `200 {items: [], next_cursor: null}` | 正常空态，不当错误、不重试 |
| 列表开关关闭 | `GET /v1/media` → `200 {items: []}`；按 ID 详情 / play 仍可用 | 正常空态，不当错误 |
| 详情 / play 越界 | `404 not_found` | 按「媒资不存在」处置，不回退、不重试 |
| 产物被策略排除 | `templates[]` 只含允许项；显式 `template_id` → `403 template_not_allowed` | 清晰度菜单按 `templates[]` 渲染；该码不触发自动重签（重签结果不变） |
| 策略收紧后的旧签名链接 | 清单 / 密钥 / `.vtt` → `403`（token 的 `tpl` 不在白名单） | `refresh()` 一次仍 403 即按终止错误上抛，不进重签循环 |
| 字幕关闭 | `subtitles[].url` 为空字符串；`.vtt` → `403 subtitle_not_allowed` | 空 `url` 视为无字幕，SDK 过滤该轨道、宿主不显示菜单 |
| 并发 `unlimited` | 不再出现 `409 session_limit` | SDK 无需改动 |

约束：

1. `listMedia` / `getMedia` / `play` 的结果不做二次过滤与策略缓存，避免与服务端语义漂移；
2. 新增 `template_not_allowed` / `subtitle_not_allowed` 进 `ErrorCode` 契约与 SDK `describeError` 文案表（SDK 单测要求覆盖全错误码）；
3. 策略变更不吊销会话（§6 E），SDK 不需要额外分支——最多下一次请求拿不到内容。

## 10. 实现备注（2026-11-26）

- **字幕 token 增加 `uid`**：共享字幕 token 原来是跨用户稳定的，但 `subtitles=false` 需要在 `.vtt` 端点按账号判定，token 载荷因此加 `uid`（`{ver, typ, mid, sid, uid, exp, kid}`，为空时整体缺失）。老 token 无 `uid` → 只依赖签发侧（不再追溯）；跨语言向量的既有用例不含 `uid`，签名输入不变。代价：字幕 URL 不再跨用户一致，CDN 缓存按用户隔离（同一用户跨会话仍稳定）。
- **清单 / 密钥多一次 JOIN**：token 只带 `sid`，模板白名单要靠 `SessionUserPolicy`（`playback_sessions JOIN users`）反查一次，点查毫秒级；顺带完成会话有效性校验。
- **密钥 URL 带 `tpl`**：密钥请求原来没有模板维度，现在 `/key?t=…&tpl=…`；策略受限用户请求不带 `tpl` 的旧链接会 403（本来也该失效）。
- **列表过滤在 `LIMIT` 之后**：受限用户单页条数可能少于 `limit`，不额外补页；策略受限才做产物探测，默认用户零新增成本。
- **分类树加载失败按不可见处理**：策略为 `categories` 且分类表查询失败时，宁可列表为空也不放开（与 §4 的不对称容错一致）。
- **列表开关只管列表**：`allow_list=false` 时列表接口直接返回空数组；详情 / play / 清单 / 密钥 / 字幕仍按播放范围与模板策略判定，不额外读分类树。
- **失效引用**：分类 / 模板被删后，策略里残留的 ID 由分发端忽略（分类闭包只收现存节点，模板白名单只是不再命中），管理端表单只列出仍存在的项，不会再把失效 ID 写回去。
