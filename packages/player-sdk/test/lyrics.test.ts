// TTML 歌词轨（ADR-0024）：轨道路径 / 空 url 保留 / 403 重签重试（spec §6.2）
import { describe, expect, it } from "bun:test";

import { createPlayerSdk } from "../src";
import { createFetchStub, errorResponse, jsonResponse, playBody, rejection } from "./helpers";

const BASE = "https://delivery.test";
const MEDIA = "55395830";
const STATIC = { mode: "static" as const, token: "static-jwt" };

const lyric = (id: string, url: string) => ({ id, label: id, is_default: id === "l1", url });
const lyricUrl = (track: string, token: string) =>
  `${BASE}/v1/media/${MEDIA}/lyrics/${track}.ttml?v=1&t=${token}`;

describe("TTML 歌词", () => {
  it("play 下发的歌词轨保留空 url（策略关闭时宿主据此显示无歌词）", async () => {
    const stub = createFetchStub((call) =>
      call.path.endsWith("/play")
        ? jsonResponse(200, playBody({ lyrics: [lyric("l1", lyricUrl("l1", "tok")), lyric("l2", "")] }))
        : errorResponse(404, "not_found", "未命中"),
    );
    const sdk = createPlayerSdk({ baseUrl: BASE, credential: STATIC, fetch: stub.fetch, autoRefresh: false });

    const handle = await sdk.play(MEDIA);
    expect(handle.lyrics.map((t) => t.id)).toEqual(["l1", "l2"]);
    expect(handle.lyrics[1].url).toBe("");
  });

  it("fetchLyricsText 拉取 TTML 原文（SDK 不解析）", async () => {
    const stub = createFetchStub((call) => {
      if (call.path.endsWith("/play")) return jsonResponse(200, playBody({ lyrics: [lyric("l1", lyricUrl("l1", "tok"))] }));
      if (call.path.includes(".ttml")) {
        return new Response("<tt><body/></tt>", {
          status: 200,
          headers: { "content-type": "application/ttml+xml; charset=utf-8" },
        });
      }
      return errorResponse(404, "not_found", "未命中");
    });
    const sdk = createPlayerSdk({ baseUrl: BASE, credential: STATIC, fetch: stub.fetch, autoRefresh: false });

    const handle = await sdk.play(MEDIA);
    expect(await handle.fetchLyricsText(handle.lyrics[0])).toBe("<tt><body/></tt>");
    expect(stub.count((c) => c.path.includes(".ttml"))).toBe(1);
  });

  it("403 bad_token 复用会话重签后重试一次", async () => {
    let playCount = 0;
    const stub = createFetchStub((call) => {
      if (call.path.endsWith("/play")) {
        playCount += 1;
        return jsonResponse(200, playBody({ lyrics: [lyric("l1", lyricUrl("l1", `tok${playCount}`))] }));
      }
      if (call.path.includes(".ttml")) {
        if (call.path.includes("tok1")) return errorResponse(403, "bad_token", "签约已过期");
        return new Response("<tt>new</tt>", { status: 200, headers: { "content-type": "application/ttml+xml" } });
      }
      return errorResponse(404, "not_found", "未命中");
    });
    const sdk = createPlayerSdk({ baseUrl: BASE, credential: STATIC, fetch: stub.fetch, autoRefresh: false });

    const handle = await sdk.play(MEDIA);
    expect(await handle.fetchLyricsText(handle.lyrics[0])).toBe("<tt>new</tt>");
    expect(playCount).toBe(2); // 首次 play + 失配后重签
  });

  it("重签后仍 403 时向上抛错并 emit error{lyrics}", async () => {
    const stub = createFetchStub((call) => {
      if (call.path.endsWith("/play")) return jsonResponse(200, playBody({ lyrics: [lyric("l1", lyricUrl("l1", "tok"))] }));
      if (call.path.includes(".ttml")) return errorResponse(403, "bad_token", "签约已过期");
      return errorResponse(404, "not_found", "未命中");
    });
    const sdk = createPlayerSdk({ baseUrl: BASE, credential: STATIC, fetch: stub.fetch, autoRefresh: false });
    const events: string[] = [];
    sdk.on((event) => {
      if (event.type === "error") events.push(event.operation);
    });

    const handle = await sdk.play(MEDIA);
    const error = await rejection(handle.fetchLyricsText(handle.lyrics[0]));
    expect(error.code).toBe("bad_token");
    expect(events).toContain("lyrics");
  });
});
