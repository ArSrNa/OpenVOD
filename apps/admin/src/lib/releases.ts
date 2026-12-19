// 更新日志数据源：CNB 仓库公开的 Releases 页面（无需任何 Token）。
//
// 为什么不走 CNB OpenAPI：OpenAPI 即使读公开仓库也要求登录凭证，部署到用户环境后
// 再让用户配一个 CNB Token 不合理。公开 Releases 页服务端渲染时把完整的 release
// 列表（含 markdown 正文、发布时间、latest 标记）以 JSON 内嵌在页面脚本里，
// 服务端请求页面并提取这段 JSON 即可，零额外配置。
//
// 风险与退化：CNB 页面结构变更会导致提取失败——抛错由 API 返回 502，
// 前端展示「前往仓库查看」入口；解析逻辑有单测覆盖，改版时同步更新即可。
import { REPO_HOME } from "./links";

/** 更新日志每页条数 */
export const RELEASES_PAGE_SIZE = 10;
/** 源站页面地址（公开可访问，不需要登录） */
export const RELEASES_SOURCE_URL = `${REPO_HOME}/-/releases`;

export interface ReleaseItem {
  tag: string;
  title: string;
  /** 原始 markdown 正文 */
  body: string;
  published_at: string;
  is_latest: boolean;
  is_prerelease: boolean;
  /** 该 release 在 CNB 上的详情页 */
  url: string;
}

export interface ReleasesPage {
  items: ReleaseItem[];
  total: number;
  page: number;
  page_size: number;
}

/** 源站页面内嵌的 releases 原始条目（只声明用到的字段） */
interface RawRelease {
  id?: string;
  tag_ref?: string;
  tag_name?: string;
  title?: string;
  name?: string;
  body?: string;
  published_at?: string;
  created_at?: string;
  is_latest?: boolean;
  is_prerelease?: boolean;
  is_draft?: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 从 HTML 中提取 `"releasesInfo":{...}` 这段结构化 JSON。
 * 不用正则匹配花括号（正文里可能有任意字符），而是从起始 `{` 做字符串感知的括号配对。
 */
export function extractReleasesInfo(html: string): RawRelease[] | null {
  const marker = '"releasesInfo":';
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.indexOf("{", markerIndex + marker.length);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          const parsed: unknown = JSON.parse(html.slice(start, i + 1));
          if (!isObject(parsed) || !Array.isArray(parsed.releases)) return null;
          return parsed.releases.filter(isObject) as RawRelease[];
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** 把源站原始条目整理为展示用结构：去草稿、按发布时间倒序、补齐详情页链接 */
export function normalizeReleases(raw: RawRelease[]): ReleaseItem[] {
  const items: ReleaseItem[] = [];
  for (const entry of raw) {
    if (entry.is_draft) continue;
    const tagRef = typeof entry.tag_ref === "string" ? entry.tag_ref : "";
    const tag = tagRef.startsWith("refs/tags/")
      ? tagRef.slice("refs/tags/".length)
      : typeof entry.tag_name === "string"
        ? entry.tag_name
        : "";
    if (!tag) continue;
    const publishedAt = typeof entry.published_at === "string" ? entry.published_at : "";
    items.push({
      tag,
      title: typeof entry.title === "string" && entry.title.trim() ? entry.title : tag,
      body: typeof entry.body === "string" ? entry.body : "",
      published_at: publishedAt,
      is_latest: Boolean(entry.is_latest),
      is_prerelease: Boolean(entry.is_prerelease),
      url: `${REPO_HOME}/-/releases/tag/${encodeURIComponent(tag)}`,
    });
  }
  items.sort((a, b) => (b.published_at || "").localeCompare(a.published_at || ""));
  return items;
}

/** 解析 Releases 页面 HTML；结构不符合预期时返回 null */
export function parseReleasesHtml(html: string): ReleaseItem[] | null {
  const raw = extractReleasesInfo(html);
  if (!raw) return null;
  return normalizeReleases(raw);
}

export function paginateReleases(
  releases: ReleaseItem[],
  page: number,
  pageSize = RELEASES_PAGE_SIZE,
): ReleasesPage {
  const size = Math.max(1, Math.floor(pageSize));
  const totalPages = Math.max(1, Math.ceil(releases.length / size));
  const safePage = Math.min(Math.max(1, Math.floor(page) || 1), totalPages);
  const start = (safePage - 1) * size;
  return {
    items: releases.slice(start, start + size),
    total: releases.length,
    page: safePage,
    page_size: size,
  };
}

/** 直接拉取全部 release（每次请求实时打 CNB 公开页，不落缓存、不依赖构建期产物） */
export async function loadCnbReleases(): Promise<ReleaseItem[]> {
  const res = await fetch(RELEASES_SOURCE_URL, {
    headers: {
      Accept: "text/html",
      "User-Agent": "OpenVOD-Admin",
    },
    signal: AbortSignal.timeout(10_000),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`拉取更新日志失败：HTTP ${res.status}`);
  const releases = parseReleasesHtml(await res.text());
  if (!releases) throw new Error("更新日志页面结构已变化，无法解析");
  return releases;
}

export async function fetchReleasesPage(page: number, pageSize = RELEASES_PAGE_SIZE): Promise<ReleasesPage> {
  return paginateReleases(await loadCnbReleases(), page, pageSize);
}
