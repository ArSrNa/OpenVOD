/// <reference types="bun" />

import { describe, expect, test } from "bun:test";

import type { MediaListItem } from "openvod-jssdk";
import { filterByMediaType } from "../src/lib/media";

const item = (id: string, media_type: "VIDEO" | "AUDIO"): MediaListItem => ({
  id,
  title: id,
  media_type,
  poster_url: null,
  duration_ms: null,
  custom: null,
});

describe("filterByMediaType", () => {
  const items = [item("v1", "VIDEO"), item("a1", "AUDIO"), item("v2", "VIDEO")];

  test("全部：原样返回", () => {
    expect(filterByMediaType(items, "ALL").map((i) => i.id)).toEqual(["v1", "a1", "v2"]);
  });

  test("音频：只留 AUDIO 媒资", () => {
    expect(filterByMediaType(items, "AUDIO").map((i) => i.id)).toEqual(["a1"]);
  });

  test("视频：只留 VIDEO 媒资", () => {
    expect(filterByMediaType(items, "VIDEO").map((i) => i.id)).toEqual(["v1", "v2"]);
  });

  test("列表未加载完返回空数组，不抛错", () => {
    expect(filterByMediaType(null, "ALL")).toEqual([]);
    expect(filterByMediaType(undefined, "AUDIO")).toEqual([]);
  });
});
