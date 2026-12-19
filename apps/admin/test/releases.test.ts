import { expect, test } from "bun:test";
import { extractReleasesInfo, normalizeReleases, paginateReleases, parseReleasesHtml } from "../src/lib/releases";

const RELEASES_PAYLOAD = {
  releases: [
    {
      id: "1",
      tag_ref: "refs/tags/1.4.3",
      title: "1.4.3",
      body: "# 管理端\n- 修复本机转码模式下一直排队的问题",
      published_at: "2026-12-09T07:13:27Z",
      is_latest: true,
      is_prerelease: false,
      is_draft: false,
    },
    {
      id: "2",
      tag_ref: "refs/tags/1.4.2",
      title: "1.4.2",
      body: "# 管理端\n- 支持在管理端内置ffmpeg转码",
      published_at: "2026-12-08T17:11:11Z",
      is_latest: false,
      is_prerelease: false,
      is_draft: false,
    },
    {
      id: "3",
      tag_ref: "refs/tags/1.4.4",
      title: "1.4.4",
      body: "草稿不应展示 } \"特殊字符\"",
      published_at: "2026-12-19T10:00:00Z",
      is_latest: false,
      is_prerelease: false,
      is_draft: true,
    },
  ],
  release_count: 3,
  tag_count: 20,
};

function buildHtml(payload: unknown): string {
  return `<html><body><script>self.__state=${JSON.stringify({
    repo: { releasesInfo: payload },
    other: { nested: { a: "}not a brace{" } },
  })}</script></body></html>`;
}

test("从页面内嵌 JSON 提取 release 列表", () => {
  const raw = extractReleasesInfo(buildHtml(RELEASES_PAYLOAD));
  expect(raw).not.toBeNull();
  expect(raw?.length).toBe(3);
});

test("页面不含 releasesInfo 或结构异常时返回 null", () => {
  expect(extractReleasesInfo("<html></html>")).toBeNull();
  expect(extractReleasesInfo('<script>{"releasesInfo":{"releases":"oops"}}</script>')).toBeNull();
});

test("归一化：过滤草稿、tag 去前缀、按发布时间倒序、生成详情页链接", () => {
  const items = normalizeReleases(RELEASES_PAYLOAD.releases);
  expect(items.map((item) => item.tag)).toEqual(["1.4.3", "1.4.2"]);
  expect(items[0].is_latest).toBe(true);
  expect(items[0].url).toBe("https://cnb.cool/arsrna/media/openvod/-/releases/tag/1.4.3");
  expect(items[0].body).toContain("修复本机转码模式下一直排队的问题");
});

test("解析整个 HTML 页面", () => {
  const items = parseReleasesHtml(buildHtml(RELEASES_PAYLOAD));
  expect(items?.length).toBe(2);
  expect(parseReleasesHtml("<html></html>")).toBeNull();
});

test("每页 10 条分页并夹取越界页码", () => {
  const items = normalizeReleases(
    Array.from({ length: 23 }, (_, i) => ({
      tag_ref: `refs/tags/1.0.${i}`,
      title: `1.0.${i}`,
      body: "",
      published_at: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
    })),
  );
  const first = paginateReleases(items, 1);
  expect(first.items.length).toBe(10);
  expect(first.total).toBe(23);
  expect(first.page).toBe(1);
  expect(first.page_size).toBe(10);
  expect(first.items[0].tag).toBe("1.0.22");

  const third = paginateReleases(items, 3);
  expect(third.items.length).toBe(3);
  expect(third.page).toBe(3);

  const beyond = paginateReleases(items, 99);
  expect(beyond.page).toBe(3);
  expect(beyond.items.length).toBe(3);
});
