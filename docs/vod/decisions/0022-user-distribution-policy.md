# ADR-0022：用户级分发策略（播放范围 / 列表可见性 / 产物模板 / 字幕 / 并发）

- 状态：已接受（2026-11-26 用户拍板，2026-11-27 补充指定媒资与列表开关；2026-11-17 由 ISSUE #66 提出，细节见 delivery-policy.md §6）
- 日期：2026-11-17
- 关联：ADR-0007（鉴权与用户体系）、ADR-0010（分发端 API 面）、ADR-0011（受限账号）、ADR-0016（分类）、ADR-0021（产物展示与默认）；spec.md §2.1.1 / §6.3 / §7.5、[delivery-policy.md](../delivery-policy.md)

## 背景

1. 分发端登录靠 JWT，JWT 的 `sub` 就是播放端用户（`users`）。所以「某个 App / 某类播放方能看到什么」天然应该挂在用户上，而不是挂在某个 App 配置里。
2. 现状里用户的策略只有一个：`users.max_concurrent_sessions`（ADR-0007）。其余都在媒资侧——`media.product_settings` 控制「这个媒资给播放端看哪几套产物」（ADR-0021），分类不参与鉴权（ADR-0016）。
3. SDK 接入方需求变了：同一个媒资库要按用户切三件事——**能拿到哪些媒资的列表**（按分类，或全部，或一条不给）、**能放哪几套转码产物**（只许某些转码模板）、**能不能拿字幕**。这些都得在管理台「用户管理」里配。
4. 关键约束：这些限制必须**在分发端强制**，且不能只卡列表——否则知道媒资 ID 就能绕过列表直接 play。

## 决策

1. **策略落在 `users.distribution_policy`（JSON 列，可空）**，不新建表，新增读取路径与 `users` 同一行（`play` 与列表都已经读 users 行）。语义：

   ```json
   {
     "list_scope": {
       "mode": "all" | "categories" | "media" | "none",
       "category_ids": ["c…"],
       "media_ids": ["m…"]
     },
     "allow_list": true,
     "template_ids": null,
     "subtitles": true
   }
   ```

   - `list_scope` 表达**允许播放范围**：`categories` 含子孙分类，`media` 按媒资 ID 精确指定；
   - `allow_list` 单独控制**能否获取列表**：`false` 时 `/v1/media` 返回空列表，但范围内媒资仍可按 ID 播放；缺省 `true` 保持向后兼容；
   - 列 `NULL` / 非法 JSON / 字段缺失 → 全部取**最宽松**默认（`all` / 允许列表 / `null` = 全部模板 / 允许字幕），与改造前行为逐字一致；
   - `categories` / `media` 集合写空 → 按 `none` 处理（不可播任何媒资），与模板集合为空 = 不限制刻意不对称；
   - `template_ids = null` 或空数组 = 不限制；非空 = 白名单（只允许播放这些转码模板的产物）；
   - `subtitles` 只允许 `true` / `false` 两态（v1 不做按轨道 / 按语言的细分）。
2. **强制点在分发端，逐层生效**（详见 delivery-policy.md §4）：

   | 位置 | 策略生效方式 |
   |---|---|
   | `GET /v1/media` | `allow_list=false` 或播放范围为 `none` → `200 {items: [], next_cursor: null}`（不报错，列表语义就是空）；否则按 `list_scope` 过滤 |
   | `GET /v1/media/{id}` | 不在播放范围内 → `404 not_found`（不泄露媒资存在性）；不受 `allow_list` 影响 |
   | `POST /v1/media/{id}/play` | 同上 404；产物不相交 → `403 forbidden`（`template_not_allowed`）；不受 `allow_list` 影响 |
   | 清单 / 密钥 | token 里带 `tpl`，每次请求校验；`template_ids` 变更后旧链接立即失效 |
   | 字幕 `.vtt` | `subtitles=false` 时 `play` 不下发轨道的 `url`，`.vtt` 端点 `403 forbidden`（`subtitle_not_allowed`） |

3. **列表与播放的「可用」语义一致**：`/v1/media` 过滤时同步剔除**没有任何允许产物**的媒资——列表里点得进去就应该放得了，避免「列表有、点开 403」。
4. **产物策略与 ADR-0021 展示设置叠加**：展示白名单决定「有什么」，用户模板策略决定「这个用户能拿什么」；策略只**收窄**，不能把媒资隐藏的产物放开。
5. **并发数不迁入策略 JSON**：`max_concurrent_sessions` 保持独立列（并发语义与「内容可见性」无关，且封禁 / 重置口令的会话吊销逻辑已耦合它）。管理台界面上「并发数」并入同一个「分发策略」面板，同时**新增 `concurrency_mode`：`limit`（默认，取列值）| `unlimited`**——`0 = 不限` 的表达力不足，管理员填 0 与「忘填」分不清。实际生效上限 = 列值 > 0 时取列值，否则不限。
6. **`list_scope.category_ids` 含子孙分类**（与 §8.1 分类筛选口径一致，取子树并集）；`mode=media` 按 `media_ids` 精确匹配，忽略分类。
7. **管理端**：`PATCH /api/admin/users/{id}` 增加 `distribution_policy` 与 `concurrency_mode` 字段（字段缺省 = 不修改），落审计 `user.update`（detail 带策略摘要）；新增只读端点 `GET /api/admin/distribution-options` 供表单取分类树与转码模板清单（不新增写入口）。
8. **策略变更的收敛**：已签发的 JWT 不携带策略，分发端每次请求按 `users` 行实时判定 → 改策略后下一个请求即生效；`play` / 列表 / 详情入口读一次用户行，清单 / 密钥 / 字幕校验 `tpl` 时同样查用户行（点查，毫秒级），不依赖 30s 配置副本，避免出现「策略已收紧、旧链接还能用」的窗口。不强制吊销会话（策略收紧比吊销温和，且吊销会打断正在播放的用户）。
9. **引用删除的容错**：策略里引用的分类 / 媒资 / 模板被删 → 读路径忽略失效 ID（`mode=categories` 或 `mode=media` 集合清空视为**不可播任何媒资**，模板集合为空视为**不限制**——两者刻意不对称，见 §4）；管理端表单只列仍存在的项。
10. **2026-11-26 拍板补充**：新建用户即可配置策略（`POST /api/admin/users` 接受同字段），用户列表展示策略摘要；分类范围含子孙、详情与海报 URL 受范围约束（越界 404）、`subtitles=false` 时 `play` 返回带 `url:""` 的轨道、策略变更不吊销会话；v1 不做策略分组、不做按标签的列表范围。逐条结论见 [delivery-policy.md](../delivery-policy.md) §6。
11. **2026-11-27 补充**：播放范围新增 `mode=media`（弹窗选择媒资，展示封面 / 名称 / ID）；列表可见性从范围中拆出为 `allow_list`（关闭后可按 ID 播放但不返回列表）；「允许获取的播放列表」改称「允许播放范围」；分发策略在用户列表操作里独立设置，不并入编辑用户弹窗。

## 理由

- **落在用户上**：JWT 的 `sub` 就是用户，策略挂用户 = 零 token 体积成本、改完即生效、不需要重签 JWT。
- **JSON 列而非关系表**：三项设置与用户严格一对一、整体读写；关系表会带来新迁移、受限账号授权、`play` 热路径额外查询，收益不成比例（同 ADR-0021 的取舍）。
- **播放范围以分类为主、媒资为辅**：分类树是已有的归类体系（ADR-0016），批量授权用分类；需要精确指定少量媒资时用 `mode=media`，两者都按 ID 引用，不引入标签等未实体化概念。列表可见性独立成开关，让「可按 ID 播放但不给列表」这种接入方式不必靠 `mode=none` 牺牲播放。
- **模板白名单而非黑名单**：与 ADR-0021 展示白名单同构，管理员挑「给谁看哪几套」更直觉；空 = 不限制，「哪些都不给」由列表范围 `none` 表达（v1 不提供「有媒资但一套产物都不给」这种自相矛盾的状态）。
- **字幕只有两态**：v1 先回答「能不能拿」；按语言 / 按轨道、外挂 vs 内嵌、防下载水印等细分等真实需求出现再说。
- **不迁移并发列**：并发上限是会话数语义，不是内容可见性；改存储在既有实现（`CountActiveSessions` + `max_concurrent_sessions`）上属于无收益的迁移。

## 后果

- `users` 增加两列（`distribution_policy` JSON、`concurrency_mode` 枚举 / 字符串），expand 迁移只加不改，MySQL 与 SQLite schema 逐字一致（`task db:parity`）。
- 分发端 `store.User` 读模型多两列；`handleMediaList` / `handleMediaDetail` / `handlePlay` / `handleManifest*` / `handleSubtitle` 增加策略判定；`ListReady` 需带上 `category_id` 并对候选做产物探测（新增一次前缀列举，见 §5 成本）。
- `/v1/media` 在「策略受限的用户」下结果变少甚至为空——对老客户端是行为变化，但只在管理员显式收紧策略后发生，默认（`NULL` 策略）逐字不变。
- 管理台用户管理新增「分发策略」入口与表单，新增一个只读选项端点。
- 新增错误码 `template_not_allowed` / `subtitle_not_allowed`（`forbidden` 语义下的细分码，见 §入口契约），契约与 Go 生成物需重跑。
- 策略 JSON 增加 `allow_list` 与 `list_scope.media_ids`，存储列不变（仍为可空 JSON）；分发端 `AllowsMedia` 取代 `AllowsCategory`，列表接口先看 `allow_list`；管理端选项端点补媒资精简清单（封面走既有 `/api/admin/media/{id}/cover`）。
- 策略配置错（如分类删光）会让用户列表变空——表单需给出明确提示，避免「播不了也不知道为什么」。

## 备选方案（未采用）

1. **新建 `user_distribution_policies` 表**：字段更规整、可外键约束分类 / 模板，但多一次 `play` 查询、多一份受限账号授权、多一份迁移；策略与用户一对一，关系表无收益。
2. **把策略编进 JWT**：可以在 token 里带白名单，但改策略必须等旧 token 过期（默认 24h），与「管理台改完立即生效」直接冲突。
3. **只在列表接口过滤**：实现最省事，但知道媒资 ID 就能 play，等于没有策略。
4. **用「标签」代替「分类」做片单**：标签目前是自由字符串（ADR-0016 明确不做实体化），无法作为稳定引用；分类树有 ID 与父子结构，更适合。
5. **把并发数迁进策略 JSON 一并管**：存储上更「整齐」，但要改既有并发判定、会话吊销耦合逻辑与契约，收益只是美观。
