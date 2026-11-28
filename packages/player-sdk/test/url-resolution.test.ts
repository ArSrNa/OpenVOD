// 请求 URL 组装（player-sdk-spec.md §1）：两类根相对路径要分开处理——
// 1) 宿主同源代理下发的资源地址（`/api/delivery/v1/...`）已含代理前缀，按 baseUrl 源站解析，不重复拼接；
// 2) SDK 内部业务端点（`/v1/media`）必须与 baseUrl 的路径段拼接，否则 CNB 上会打成 player 自己的 404。
import { describe, expect, it } from "bun:test";

import { createPlayerSdk } from "../src";
import { createFetchStub, jsonResponse, textResponse } from "./helpers";

const PROXY_BASE = "https://player.test/api/delivery";
const RELATIVE_VTT = "/api/delivery/v1/media/m1/subtitles/t1.vtt?t=tok";

describe("根相对资源地址解析", () => {
  it("业务端点与 baseUrl 路径段拼接（不丢 /api/delivery 前缀）", async () => {
    const stub = createFetchStub(() => jsonResponse(200, { items: [], next_cursor: null }));
    const sdk = createPlayerSdk({
      baseUrl: PROXY_BASE,
      credential: { mode: "static", token: "jwt" },
      fetch: stub.fetch,
    });

    await sdk.listMedia({ limit: 50 });

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toBe(`${PROXY_BASE}/v1/media?limit=50`);
  });

  it("attach 模式的字幕 URL 以 baseUrl 源站补全（不重复 /api/delivery 段）", async () => {
    const stub = createFetchStub(() => textResponse(200, "WEBVTT\n"));
    const sdk = createPlayerSdk({ baseUrl: PROXY_BASE, fetch: stub.fetch });

    const handle = sdk.attachPlayback({
      media_id: "m1",
      manifest_url: "/api/delivery/v1/media/m1/manifest/master.m3u8?t=m",
      subtitles: [{ id: "t1", lang: "zh", label: "中文", is_default: true, source_format: "VTT", url: RELATIVE_VTT }],
    });

    const text = await handle.fetchSubtitleText(handle.subtitles[0]);
    expect(text).toContain("WEBVTT");
    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0].url).toBe(`https://player.test${RELATIVE_VTT}`);
  });

  it("绝对 URL 原样使用", async () => {
    const stub = createFetchStub(() => textResponse(200, "WEBVTT\n"));
    const sdk = createPlayerSdk({ baseUrl: PROXY_BASE, fetch: stub.fetch });
    const absolute = "https://cdn.example.com/proceed/m1/subtitles/t1.vtt?t=tok";

    const handle = sdk.attachPlayback({
      media_id: "m1",
      manifest_url: "/api/delivery/v1/media/m1/manifest/master.m3u8?t=m",
      subtitles: [{ id: "t1", lang: "zh", label: "中文", is_default: true, source_format: "VTT", url: absolute }],
    });

    await handle.fetchSubtitleText(handle.subtitles[0]);
    expect(stub.calls[0].url).toBe(absolute);
  });
});
