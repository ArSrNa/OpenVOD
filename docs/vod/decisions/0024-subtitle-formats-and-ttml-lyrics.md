# ADR-0024：字幕格式扩展与 TTML 歌词轨

- 状态：已接受（2026-11-28 用户拍板）
- 日期：2026-11-28
- 关联：ADR-0006（token 类型）、ADR-0009（字幕）、ADR-0016（自定义元数据）、ADR-0022（分发策略）、ADR-0023（音频媒资）；AMLL <https://amll.dev/>

## 背景

1. 现有字幕链路是 WebVTT 单格式：`media_subtitles` 表、`proceed/{id}/subtitles/{trackId}.vtt`、`/v1/media/{id}/subtitles/{trackId}.vtt`、`text/vtt`、typ=v token、SDK `fetchVttText`，整条链路写死。
2. 用户要求字幕可选 `vtt / srt / lrc / ttml`，其中 **TTML 是音频媒资的特色功能**，用 AMLL（Apple Music-like Lyrics）做逐字歌词渲染，与其他字幕分开。
3. AMLL 是纯前端歌词组件库（Core v0.7.2，支持 LRC / TTML 解析、生成与转换），不负责音频传输与播放；HLS 仍由播放器负责，两者通过播放进度对齐。

## 决策

### 1. 普通字幕：上传时归一化到 WebVTT

- 管理端字幕上传接受 `vtt / srt / lrc` 三种格式；在服务端解析并转换成 WebVTT 后写入 `media_subtitles`，`storage_key` 仍为 `proceed/{mediaId}/subtitles/{trackId}.vtt`。
- `media_subtitles` 增加 `source_format`（`VTT | SRT | LRC`，默认 `VTT`）供界面回显来源格式；转换逻辑为纯函数并带单测，非法内容返回 400。
- 分发端、契约、SDK、播放器**零改动**：`.vtt` 路由、`text/vtt`、typ=v token、`fetchVttText` 全部沿用。
- `lrc` 只有整行时间，转 VTT 后无逐字时间——按用户口径，`lrc` 属于普通字幕；逐字歌词走 TTML 轨。

### 2. TTML 歌词是独立实体，与字幕分开

- 新建 `media_lyrics` 表，不塞进 `media_subtitles`：

  | 字段 | 说明 |
  |---|---|
  | `id` | cuid，同时是轨道 ID、存储文件名与 API 路径参数 |
  | `mediaId` | 外键 `onDelete: Cascade` |
  | `label` / `isDefault` | 展示名 / 默认轨 |
  | `storageKey` | `proceed/{mediaId}/lyrics/{id}.ttml` |
  | `bytes` / `contentVersion` | 体积 / 内容版本（覆盖文本 +1，URL 带 `?v=`） |
  | `status` / `createdBy` / `createdAt` / `updatedAt` | 沿用字幕轨道的同名字段口径 |

- **多轨按独立 `id` 区分，不按语言**：不设 `lang` 字段，也不做 `(mediaId, lang)` 唯一约束。歌词是同一首音频的不同版本 / 排版，不是语言切分；同一 `mediaId` 可挂多条 lyrics，UI 按 `label` 列出、按 `isDefault` 选默认。
- `PROCEED_RESERVED_SEGMENTS` 增加 `lyrics`，避免被当作模板产物分组。

### 3. TTML 分发链路

- 新增 token 类型 `typ=l`（歌词），`@openvod/shared` 的 `TOKEN_TYPES` 与 Go `internal/token` 手工对齐；载荷沿用 `mid / sid / exp / kid`，共享 token 携带 `uid`（同 ADR-0009 的字幕口径）。
- 新增端点 `GET /v1/media/{id}/lyrics/{trackId}.ttml`，`Content-Type: application/ttml+xml; charset=utf-8`；鉴权顺序与字幕一致（ID 白名单 → token → 策略 → `contentVersion` → 按 `storageKey` 读对象）。
- `play` 响应新增 `lyrics[]`（与 `subtitles[]` 同构，URL 指向 `.ttml`）；策略关闭时不下发 URL，返回带 `url:""` 的轨道。
- 缓存策略与字幕一致：共享 token 窗口对齐 exp → `public, max-age=`；`?v=` 参与缓存键，覆盖文本立即换 URL。
- 新增错误码 `lyrics_not_allowed`（`forbidden` 语义），进共享错误码表与 Go 契约。

### 4. 权限与 SDK 边界

- `users.distribution_policy` 增加 `lyrics: boolean`（默认 `true`，NULL / 缺失按 `true`），与 `subtitles` 并列的两态开关；关闭时 `.ttml` 端点 403、`play` 不给 URL。
- player-sdk 只提供 `fetchLyricsText(track)` 拉取文本，**不解析、不渲染** TTML（沿用 SDK「不做字幕解析」的边界）。
- 逐字渲染放在 `apps/player`（最终选用 `ttml-lyrics`，见修订记录）：拿到 TTML 文本后交给歌词组件，把播放器当前时间喂进去；SDK 不依赖任何渲染库。

## 理由

- **普通字幕归一化**：三种输入格式的价值在上传便利，播放侧维护一套 VTT 足够；srt→VTT 是时间轴格式变换，lrc→VTT 是逐行文本映射，都是确定性的纯函数。
- **歌词独立成表**：生命周期、token 类型、端点、内容类型、渲染组件、权限开关都与字幕不同；混入 `media_subtitles` 会让 `@@unique([mediaId, lang])` 和 VTT 校验处处特判。
- **按 id 多轨而非按 lang**：用户明确要求；歌词版本不是语言选项，强行塞 `lang` 会导致同一语言多版本无法共存。
- **AMLL 只在播放器层**：SDK 保持传输层职责，避免把第三方渲染库绑进 SDK 依赖。

## 后果与风险

- 新增一张表、一个新 token 类型、一个新错误码、一个新分发端点；`task contracts` 后 Go 生成物必须入库。
- TTML profile 差异大（Apple Music 风格与普通 TTML DS 的命名空间 / 逐字 span 不同），AMLL 的兼容性需先拿真实样本实测；实测不通过时先以「原样下发 + AMLL 解析失败则降级为纯文本」兜底。
- TTML 文件上限沿用字幕的 5 MiB（低于 P0 响应体 6 MB 约束）。
- 歌词轨不参与转码模板策略（`template_ids`），与字幕一致；只受 `lyrics` 开关与 `media_types` 范围约束（ADR-0025）。

## 备选方案（未采用）

1. **TTML 也转成 VTT 塞进 `media_subtitles`**：逐字时间轴无法无损映射，且无法接入 AMLL，否决。
2. **字幕表加 `format` 字段、分发端按格式返回不同 Content-Type**：播放器 / SDK 要按格式分叉，且歌词权限与字幕权限混在一起，否决。
3. **歌词按 `lang` 区分多轨**：同一语言多版本无法共存，与用户口径不符，否决。
4. **把 TTML 解析放进 player-sdk**：SDK 会绑死第三方渲染库，与「SDK 只做传输」的现有边界冲突，否决。

## 修订记录

- **2026-11-29（歌词渲染暂缓接入 AMLL，先交付后端 + SDK）**：AMLL 的 npm 包为 **AGPL-3.0-only**，与本仓库 Apache-2.0 不兼容；直接编进 `apps/player` 会要求播放端整体按 AGPL 分发。用户决定本轮不引入该依赖：TTML 的上传 / 存储 / 分发 / 权限 / SDK `fetchLyricsText` 全部落地，`apps/player` 的歌词渲染层保持空位。后续若要接入，需先确认播放端的许可证策略（或改为自研轻量逐字高亮组件，仅依赖 SDK 下发的 TTML 原文）。
- **2026-11-29（渲染方案定为 am-lyrics，播放器已接入）**：经对比验证，改用 `@uimaxbai/am-lyrics`（**MPL-2.0**，文件级 copyleft，作为独立 npm 依赖引入不改变宿主许可证），不引入 AGPL 的 AMLL。接入点 `apps/player/src/components/LyricsStage.tsx`：`play.lyrics[]` → `handle.fetchLyricsText` 拉原文 → 每帧把媒体时钟（毫秒）写进组件；多轨按 `id` 切换、默认取 `is_default`；策略关闭（`url` 为空）时不渲染歌词区。两个已知兼容问题在播放端收口：① AMLL 风格行内 `ttm:role="x-translation"` 渲染器不识别，先转成 Apple metadata 翻译（`translation` / `text` 双写 `for`），带单测；② 组件自带的页脚与下载区（含第三方歌词源列表）在 Shadow DOM 内注入样式隐藏，同时 `noAutoAlternates` 关闭自动换源。对比用 MVP（`apps/lyrics-lab`）已删除。管理端音频预览复用同一渲染器：TTML 歌词轨原样逐字；普通字幕（VTT / SRT / LRC 由上传链路归一化成 WebVTT）先转**行级** TTML（只有整行 `begin/end`，不造逐字时间）再交给 am-lyrics 逐行滚动，见 `apps/admin/src/lib/lyrics-ttml.ts`。
- **2026-12-26（音频媒资只保留 TTML 歌词）**：音频媒资管理不再提供字幕上传（管理端隐藏字幕入口与列，`/subtitles` 页只列视频媒资，服务端 `createSubtitle` / `replaceSubtitleContent` 对 `AUDIO` 返回 400）；音频页只提供 TTML 歌词上传，客户端与服务端均只接受 `.ttml`，内容校验要求根元素为 `<tt>`。视频字幕仍接受 VTT / SRT / LRC。
- **2026-12-30（歌词渲染改为 `ttml-lyrics`，移除 `@uimaxbai/am-lyrics`）**：播放器与管理端统一改用 [ttml-lyrics](https://cnb.cool/arsrna/os/ttml-lyrics) 发布的 npm 包 `ttml-lyrics`（零运行时依赖的 Web Component，`^0.1.9`），移除 `@uimaxbai/am-lyrics` 与 `@lit/react`。该组件原生支持行内 `ttm:role="x-translation"` 与 Apple metadata 译文，故删除两端 `adaptTtmlTranslations` 及对应守卫测试；播放端 `apps/player/src/components/LyricsStage.tsx`、管理端 `apps/admin/src/components/TtmlLyricsStage.tsx` / `TtmlLyricsPreview.tsx` 均通过 `setLyricLines(ttml)` 喂原文、每帧 `setCurrentTime(ms)` 对齐时钟、监听 `lineclick` 跳转。管理端普通字幕仍由 `cuesToTtml` 转行级 TTML 逐行滚动。
