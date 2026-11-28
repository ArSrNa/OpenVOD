# ADR-0023：音频媒资（类型、元数据、封面与 audio-only HLS）

- 状态：已接受（2026-11-28 用户拍板）
- 日期：2026-11-28
- 关联：ADR-0004（数据库）、ADR-0006（加密与播放密钥）、ADR-0008（转码流水线）、ADR-0014（转码模板与产物布局）、ADR-0016（分类与自定义元数据）、ADR-0021（产物展示）；配套 [ADR-0024](./0024-subtitle-formats-and-ttml-lyrics.md) / [ADR-0025](./0025-distribution-type-and-category-kind.md)

## 背景

1. 现有 `media` 全部按视频处理：上传 `accept="video/*"`、ffprobe 必须有分辨率、转码模板强制 x264/x265 + 分辨率档位 + 水印、主清单带 `RESOLUTION`。
2. 用户要求新增音频媒资管理，沿用现有元数据（系统 probe + 自定义元数据：分类 / 描述 / 标签）、封面、转码发起与播放链路。
3. 用户确认的边界：音频要封面（只能手动上传，没有帧可截）；不需要多码率；源文件保留；加密走 audio-only HLS，与视频共用同一套 AES-128 密钥链路；播放器形态按媒资类型区分，前端分两个页面。

## 决策

### 1. 媒资类型

- `media` 增加 `mediaType`（`MediaType` 枚举 `VIDEO | AUDIO`，默认 `VIDEO`）。这是媒资**是什么**，与分类的 `kind`（归到哪一棵分类树，ADR-0025）是两个正交维度。
- 两份 Prisma schema 同步；MySQL 走 expand 迁移（只加列、带默认，既有行全为 VIDEO），SQLite 走 `db push`。
- 分发端 `MediaListItem` / `MediaDetail` 契约增加 `media_type`，SDK 据此选择音频 / 视频播放器；不新增播放端点。

### 2. 上传与存储

- 上传入口接受音频扩展名：`mp3` / `m4a` / `aac` / `wav` / `flac` / `ogg` / `opus`，MIME 映射为 `audio/*`；`contentTypeFor()` 按扩展名判定。
- 存储布局不变：`original/{id}.{ext}` 即媒资索引，`metadata/{id}/probe.json` 存原始探测，`proceed/{id}/{templateId}/` 存产物。不新增存储分区。
- 删除语义不变：硬删全级联（含 `hls_keys`），源文件随媒资一起删。

### 3. 元数据

- `summarizeProbe()` 已保留全部音轨的 `codec / profile / sampleRate / channels / channelLayout / bitrate`；音频媒资沿用同一函数，无需另写解析器。
- `MediaDetail.probe` 契约补 `sample_rate` / `channels` / `channel_layout` / `audio_profile`，`width` / `height` / `video_codec` 对音频为 `null`；分发端 `parseProbe` 容忍无 `video` 段（现有代码已如此）。
- 自定义元数据（分类 / 描述 / 标签）整套复用：`media.customData` 投影、`metadata/{id}/custom.json` 导出、分发端公开白名单，均不按类型分叉。
- 上传完成后的异步元数据生成对音频同样执行。

### 4. 封面

- 音频没有画面可截帧，封面来源收敛为两条：**上传后自动从音频内嵌图提取**（ID3 APIC / MP4 `covr` / FLAC picture，ffprobe 里表现为 `attached_pic` 视频流）；**手动上传**仍保留，可覆盖自动提取的结果。
- 存储键沿用 `cover/{id}/poster.{ext}`，预览接口不变。
- 2026-11-29 修订：自动提取挂在元数据生成里（上传完成后的异步探测 + 手动「生成元数据」都会触发），只在 `mediaType=AUDIO`、`posterKey` 为空且确实存在内嵌图时执行；输出统一转成 JPEG 写入 `cover/{id}/poster.jpg` 并回写 `posterKey`。提取失败只告警，不影响元数据生成与上传成功。

### 5. 转码模板

- `transcode_templates` 增加 `kind`（`TemplateKind` 枚举 `VIDEO | AUDIO`，默认 `VIDEO`），决定该模板可用于哪类媒资；发起转码时校验模板 kind 与媒资 `media_type` 一致，不一致返回 400。
- 音频模板参数独立 schema：`{ codec: "aac", bitrate_kbps, sample_rate?, channels? }`。`resolutions` / `fps` / `preset` 不适用，`keep_original=false`，`watermark_id=null`（无画面可烧录）。`encrypt` 仍由模板决定。
- 音频模板**单档产物**，不做 ABR ladder——用户明确不需要多码率。

### 6. Worker 执行链

- `executor.ts` 的探测分支：`AUDIO` 媒资跳过「无宽高即失败」的硬检查，改为要求至少一条音频流；`SourceInfo` 的 `width` / `height` 记为 0。
- 逐档计划固定单档，目录名 `audio`（不用 `{height}p`）；跳过抽帧 / 海报生成；日志与 `ExecutedVariant` 的宽高记 0。
- 音频 ffmpeg argv：`-vn -c:a aac -b:a {bitrate}k [-ar {sample_rate}] [-ac {channels}] -hls_time {n} -hls_playlist_type vod -hls_segment_filename {outDir}/seg-%05d.ts [-hls_key_info_file ...] {outDir}/index.m3u8`。
- 主清单只写一条 `EXT-X-STREAM-INF`（BANDWIDTH 取音频码率），**不带 `RESOLUTION`**；子清单与分片键沿用现有布局。
- 加密完全复用 ADR-0006：`key_info` 文件、CEK 生成 / 封装、产物上传成功后写 `hls_keys`（每媒资一份）、`/v1/media/{id}/key` 解封下发，均不按类型分叉。

### 7. 分发端

- `play` → 主清单 → 子清单 → 分片 → 密钥链路不变：`RewriteMaster` 改写所有非注释行，天然兼容单条 `EXT-X-STREAM-INF` 的音频主清单；`RewriteVariant` 处理 `EXT-X-KEY` 与分片行，与视频同构。
- `probe` 契约补音频字段；`playable` 仍等于 `READY` 且存在产物。
- 播放端（`apps/player` / SDK）按 `media_type` 选择 `<video>` + hls.js 或 `<audio>` + hls.js；前端音频与视频分两个页面。

## 理由

- **同一张 `media` 表加类型列**：分类 / 描述 / 标签 / 字幕 / 会话 / 密钥都挂在 `media` 上，独立建音频表要复制整套关联和鉴权，收益不成比例。
- **audio-only HLS 而非 progressive 直出**：加密、签名 token、会话吊销、并发上限、产物模板策略都能原样复用；音频编码成本比视频低几个数量级，多一次转码的代价可忽略。
- **上传时归一化字幕格式、转码时才定编码参数**：见 ADR-0024；音频只做单档 AAC，避免引入第二套 ABR 状态机。

## 后果与风险

- `media` 与 `transcode_templates` 各加一列，两份 schema 必须同步（`task db:parity`），MySQL 迁移只加不改。
- 现有「媒资就是视频」的硬编码点要逐一按类型分流：上传 accept / MIME、`executor.ts` 宽高检查、`buildPlans()` 档位命名、`buildMasterPlaylist()` 的 `RESOLUTION`、poster 抽帧、模板表单的分辨率 / 水印字段。
- 音频主清单不带 `RESOLUTION`，需回归 hls.js 与 Safari 原生 HLS 的纯音频播放（含 AES-128）；验证不过时退回带冗余 `RESOLUTION` 的写法，不改变链路。
- `wav` / `flac` 源片体积大，`DOWNLOADING` 阶段磁盘峰值需按最坏音源重估。

## 备选方案（未采用）

1. **独立 `audio_media` 表**：隔离性好，但要复制字幕 / 密钥 / 会话 / 分类 / 审计的全部关联，且分发端要出第二套 API，否决。
2. **音频走 progressive 文件 + 签名 URL 直出**：无需转码，但无法用 AES-128 与现有密钥链路，会话吊销 / 产物策略要另起一套，否决。
3. **音频复用视频模板（只是不带画面）**：模板参数里 `resolutions` 必填、`codec` 只允许 x264/x265，无法表达纯音频，否决。
