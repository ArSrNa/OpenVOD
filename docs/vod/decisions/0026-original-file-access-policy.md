# ADR-0026：分发策略允许访问未转码原文件

- 状态：已接受（2026-11-29 用户提出）
- 日期：2026-11-29
- 关联：ADR-0005（仅 S3 兼容存储）、ADR-0006（token 与会话）、ADR-0019（资产 URL 签名可插拔）、ADR-0021（产物展示与默认）、ADR-0022（用户级分发策略）

## 背景

1. 用户分发策略（ADR-0022）现有播放范围、列表开关、转码产物白名单、字幕 / 歌词开关，没有「原文件」维度。
2. 业务需要按账号开放原始文件：拿到的是上传时的原视频 / 原音频，没有转码流程；同时仍受签名保护，不能靠猜 `original/{id}.{ext}` 直接取对象。
3. 原文件不适合走 HLS 改写链路：它是单个容器文件，字节不能经过函数（P0）；管理端已有 `/api/admin/media/{id}/original` 走预签名 302，分发端需要同形态但有账号鉴权的入口。

## 决策

1. **`distribution_policy` 增加 `allow_original: boolean`，缺省 `false`**（与策略里其它「缺省最宽松」字段刻意不同）：这是新增权限，老账号升级后不能凭空拿到原文件。列仍是同一个可空 JSON，无迁移、无新表。
2. **原文件作为一项独立「清晰度」**：伪产物 ID 固定为 `original`（真实模板 ID 是 cuid，不会冲突），展示名「原文件」；`play` 的 `templates[]` 在允许时追加该项，排在 HLS 产物之后。两份实现共用 `@openvod/shared` 的 `ORIGINAL_PRODUCT_ID` / `ORIGINAL_PRODUCT_NAME` 常量（Go 侧手工对齐）。
3. **选择方式**：`POST /v1/media/{id}/play` 的 `template_id: "original"`。
   - `allow_original=false` → `403 template_not_allowed`；
   - 未转码（`status != READY`）但有 `source_key` → 只能选原文件，显式指定别的产物按 `409 not_playable`；
   - 无允许产物但原文件可用 → 自动回退到原文件，避免「列表有、点开 403」；
   - 原文件项不受 `template_ids` 白名单约束；白名单只管 HLS 模板产物。
4. **签名保护沿用现有机制**：`play` 返回的 `manifest_url` 在原文件场景下指向 `GET /v1/media/{id}/original?t=<token>&tpl=original`。端点校验顺序：typ=m token + mid 绑定 + 会话未吊销（同清单 / 密钥）→ `tpl=original` → 会话反查用户策略允许原文件 → 媒资行有 `source_key` → `Blob.PresignGet` 302 直出。策略变更下一个请求即生效；302 目标的有效期受签名 URL TTL 约束，与分片一致。
5. **列表 / 详情**：允许原文件的账号，`/v1/media` 额外返回有原文件但未转码的媒资（排除 `ARCHIVED`），详情的 `playable` 同步为 `true`。默认账号仍只看到 `READY`，行为逐字不变。
6. **不新增 token 类型、错误码、数据库列**：token 沿用 typ=m（会话绑定），被拒沿用 `template_not_allowed`；`source_key` 是 `media` 既有列，只需加入分发端读模型。跨语言 token 向量与 Go 生成契约因此都不用重跑。

## 理由

- **复用会话与 token**：原文件需要「改策略立即失效」的能力，共享 token（字幕那种）做不到；typ=m 已经是按会话实时校验的现成通道。
- **302 而不是代理字节**：P0 规定视频字节不经过函数；签名 URL 的有效期与吊销收敛口径和分片完全一致，不引入新安全模型。
- **缺省 false**：其它策略字段缺省最宽松是为了「升级不改变既有可播内容」；原文件是新增能力，缺省最宽松反而会扩大老账号权限，方向相反。

## 后果

- `store.Media` 多读 `source_key`；`ListReady` 保留原语义，新增 `ListMedia(includeOriginal)` 供分发策略调用。
- 管理端「分发策略」弹窗多一个开关，列表摘要多一个标签；审计摘要多一个布尔字段。
- 播放端从 `templates[]` 里看到 `original` 时，把 `manifest_url` 当文件地址而不是 HLS 清单交给播放器；SDK 不需要改字段，宿主按 `template_id` 分流。
- 未转码媒资进入列表仅限显式打开开关的账号；原文件对象不存在时原文件请求返回 `404`，不打断其余产物播放。
