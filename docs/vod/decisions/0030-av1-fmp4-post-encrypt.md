# ADR-0030：AV1 转码（fMP4 + 后置 AES-128 加密）

- 状态：已接受（2026-12-09，用户决策）
- 日期：2026-12-09
- 关联：ADR-0006（加密与播放密钥）、ADR-0008（转码流水线）、ADR-0014（模板存储）、ADR-0023（音频）、ADR-0029（管理端本地转码）

## 背景

转码需要新增 AV1 输出。现有链路是 H.264/H.265 + MPEG-TS + ffmpeg `-hls_key_info_file` 的 AES-128 整段加密（ADR-0006）。实测两条硬约束：

- **AV1 不能放进 MPEG-TS**：ffmpeg 能把 AV1 写进 `.ts`，但流被标成私有类型，`ffprobe` 识别为 `bin_data`，播放器无法解码；同样内容放 fMP4 才能识别为 `av1/av01`。
- **ffmpeg 不支持加密 fMP4**：`hlsenc.c` 在 `key_info_file` / `-hls_enc` + `SEGMENT_TYPE_FMP4` 时直接返回 `AVERROR_PATCHWELCOME`（`Encrypted fmp4 not yet supported`）。本地 6.1、Debian bookworm 5.1.9、截至 2026-12-09 的 ffmpeg master 都是这个行为，换版本解决不了。

CENC 可以加密 fMP4，但要 EME/DRM：Safari 只认 FairPlay，ClearKey 覆盖不了；hls.js 的 fMP4 SAMPLE-AES 也依赖 EME。没有 license server 时 CENC 的防护等级与 AES-128 相同（ADR-0006 备选记录），v1 不引入。

## 决策

### 1. AV1 输出 fMP4，加密改为后置 AES-128

- AV1 模板输出 HLS + fMP4（CMAF）：`-hls_segment_type fmp4`、`-hls_fmp4_init_filename init.mp4`、`-hls_segment_filename .../seg-%05d.m4s`。
- H.264 模板继续 TS；H.265 现状也是 TS，但 TS 直封 HEVC 的兼容性问题另案处理，建议随后复用同一条 fMP4 路径迁移。已有产物不改。容器由编码器决定（`codec=libsvtav1` → fMP4），v1 不作为模板字段暴露，避免非法组合。
- 加密方式：ffmpeg 只出**明文** fMP4；执行器在转码完成后、上传之前，对每个 `.m4s` 做 AES-128-CBC + PKCS7 整段加密；`init.mp4` 保持明文；在子清单的 `#EXT-X-MAP` 前插入 `#EXT-X-KEY:METHOD=AES-128,URI="<占位>",IV=0x<iv>`。
- IV 沿用 `hls_keys.iv`（每个媒资一个，所有分片复用），与现有 TS 路径一致；本次不改 IV 模型，也不引入 per-segment IV。
- 密钥模型不变：每媒资一份 CEK、随机 IV、`kid`、MK 封装、`/v1/media/{id}/key` 返回 16B 明文 CEK、会话吊销、CEK 轮换（`key_plan`）全部复用。分发端 `playlist.go` 已处理 `EXT-X-MAP` 与 `EXT-X-KEY` URI 改写，不需要新的鉴权形态。
- 加密实现放在 `packages/transcode-runner`（worker 与 admin 本机转码共用），纯函数 + 单测；取消检查放在分片之间；任一分片失败则任务失败、不上传任何对象，旧产物不受影响。

### 2. AV1 编码参数

- 编码器 `libsvtav1`（Debian bookworm ffmpeg 5.1.9 已带；不用 libaom-av1，慢一个量级）。
- preset 为 **0–13 整数**（现有 x264/x265 的字符串 preset 不能传，`-preset fast` 会报 `Unable to parse option value "fast"`）；CRF 范围 **0–63**（现有契约是 0–51）。
- 关键帧对齐：按 `-g = hls_time × fps` 并加 `-force_key_frames expr:gte(t,n_forced*<hls_time>)`，避免 SVT-AV1 默认长 GOP 把 6 秒分片拉成十几秒。
- v1 用 8-bit（`yuv420p`）。10-bit / HDR 后续单独决策。
- 码率模式：`-b:v` 沿用；`-maxrate` / `-bufsize` 在 SVT-AV1 上的语义需实测，未验证前不把 x264 的三件套直接套到 AV1。

### 3. 主清单

- AV1 模板的主清单用 `#EXT-X-VERSION:7`，并补 `CODECS`（AV1 的 `av01.P.LLT.DD`，按实际 profile / level / 位深生成，单测对齐 ffprobe）；TS 模板仍是版本 3。
- 建议同时补 `FRAME-RATE`、`AVERAGE-BANDWIDTH`，播放器选流更稳；这两项不阻塞 AV1 上线。

### 4. 分发与播放

- `.m4s` 与 `init.mp4` 上传 Content-Type 用 `video/mp4`（现在只有 `.m3u8` / `.ts` 的映射，其他落 `application/octet-stream`）。
- 分发端路径校验、`EXT-X-MAP` 改写、S3 预签名、`no-store` 纪律均已覆盖，不需要新端点。
- AV1 **不作为默认模板**。默认仍是 H.264；AV1 依赖浏览器 MSE 解码能力，Safari 旧设备不支持。管理端模板列表和预览提示标注「AV1，需浏览器支持」。
- `keep_original`（`-c copy`）v1 仍只接受 H.264 源；AV1/HEVC 源在发起时拒绝，提示改用转码模板。要支持 AV1 源的只加密流程，另开 fMP4 `-c copy` 决策。

### 5. 契约与管理端

- `codec` 枚举增加 `libsvtav1`；`preset` 允许 x264/x265 字符串或 AV1 的 0–13 整数；CRF 上限按编码器分支（AV1 63，其余 51），由 `superRefine` 校验。
- 管理端模板表单按编码器切换 preset 选项与 CRF 范围；AV1 显示「0–13，越大越快」的说明。
- `format` 保持 HLS；不新增 `segment_type` 字段。

## 实现落点

| 位置 | 改动 |
|---|---|
| `packages/contracts/src/index.ts` | codec / preset / CRF 校验 |
| `packages/transcode/src/template.ts` | AV1 分支 argv（fMP4、`-g`、关键帧、音频）；`keep_original` 源编码校验 |
| `packages/transcode/src/index.ts` | 主清单版本 / CODECS |
| `packages/transcode-runner/src/executor.ts` | `.m4s` / `init.mp4` Content-Type；转码后、上传前调用后置加密 |
| 新增 `packages/transcode-runner/src/fmp4-encrypt.ts` | AES-128-CBC/PKCS7、清单插入 KEY、单测 |
| `apps/admin/src/components/TemplatesManager.tsx` | 编码器选项、AV1 参数表单、提示 |
| `apps/delivery` | 不改代码；补 `EXT-X-MAP` / fMP4 分发的回归测试 |
| `apps/worker/Dockerfile`、`apps/admin/Dockerfile` | 已带 libsvtav1，无需改 |

## 备选（否决）

- **AV1 + TS**：实测不可播（`bin_data`），否决。
- **ffmpeg 直接加密 fMP4**：上游明确不支持，换 ffmpeg 版本无效，否决。
- **CENC + ClearKey**：Safari 不支持，hls.js 的 fMP4 SAMPLE-AES 依赖 EME、ClearKey 路径不完整，否决。
- **CENC + Widevine/FairPlay**：需要 license server、证书、播放器 EME 集成，超出 v1；保留为未来演进，触发条件沿用 ADR-0006（接 DRM、需 DASH、带宽成本敏感）。
- **AV1 只做不加密模板**：可以作为临时开关，但不是本决策；默认模板仍应支持加密。

## 后果与风险

- 同一套分发链路出现 TS 与 fMP4 两种分片，测试矩阵变大；建议下一步把 HEVC 也迁到 fMP4，收敛成「H.264 用 TS，AV1/HEVC 用 fMP4」，最终可视兼容性统一到 fMP4。
- 后置加密是手写密码学代码，必须按 HLS 规范实现（只加密媒体分片、init 明文、PKCS7、显式 IV），并用解密往返、播放器实测覆盖；不要用「看起来能播」代替测试。
- AV1 编码耗时高于 x264；单 worker 串行下任务时长会上升，管理端本机转码同样。需要在任务设置里保留并发 / 超时余量。
- `hls.js` 与 Safari 对 AES-128 + fMP4 的行为需要实测；规范允许，但播放器实现有差异。上线前用真实设备回归，失败时可按媒资 / 模板关闭 AV1，不影响 H.264。
- 现有 `open-questions #5`（v1 统一 TS）被本决策按编码器细分；CENC 的迁移条件不变。

## 修订记录

- 2026-12-09：首版，用户拍板 AV1 走 fMP4 + 后置 AES-128，不引入 CENC。
