/// <reference types="bun" />

// 音频内嵌封面识别（ADR-0023 修订）：ID3 APIC / MP4 covr / FLAC picture 在 ffprobe 里
// 都是 `codec_type=video` + `disposition.attached_pic=1` 的流；纯函数便于在无 ffmpeg 环境断言。
import { describe, expect, test } from "bun:test";

import { hasEmbeddedArtwork } from "../src/lib/cover-extract";

describe("hasEmbeddedArtwork", () => {
  test("带 attached_pic 的视频流 → true", () => {
    expect(
      hasEmbeddedArtwork({
        streams: [
          { codec_type: "audio", codec_name: "mp3" },
          { codec_type: "video", codec_name: "mjpeg", disposition: { attached_pic: 1 } },
        ],
      }),
    ).toBe(true);
  });

  test("普通视频流 / disposition 缺失 → false", () => {
    expect(hasEmbeddedArtwork({ streams: [{ codec_type: "video", codec_name: "h264" }] })).toBe(false);
    expect(
      hasEmbeddedArtwork({ streams: [{ codec_type: "video", disposition: { attached_pic: 0 } }] }),
    ).toBe(false);
  });

  test("脏数据不抛错", () => {
    expect(hasEmbeddedArtwork(null)).toBe(false);
    expect(hasEmbeddedArtwork({})).toBe(false);
    expect(hasEmbeddedArtwork({ streams: "nope" })).toBe(false);
    expect(hasEmbeddedArtwork({ streams: [null, 1] })).toBe(false);
  });
});
