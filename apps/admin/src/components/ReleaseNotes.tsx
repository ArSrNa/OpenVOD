"use client";

// 「关于」页 → 更新日志栏目：从 CNB 公开 Releases 页拉取（经 /api/admin/releases），
// 一页 10 条，展示 tag + 版本说明（markdown 轻量渲染）。
import { Alert, Button, Empty, Pagination, Spin, Tag, Typography } from "antd";
import dayjs from "dayjs";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { REPO_HOME } from "@/lib/links";
import type { ReleaseItem, ReleasesPage } from "@/lib/releases";

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) nodes.push(text.slice(lastIndex, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${index++}`;
    if (token.startsWith("**")) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("`")) {
      nodes.push(
        <code key={key} className="rounded bg-black/5 px-1 py-0.5 text-[0.9em] dark:bg-white/10">
          {token.slice(1, -1)}
        </code>,
      );
    } else {
      const link = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/.exec(token);
      nodes.push(
        link ? (
          <Typography.Link key={key} href={link[2]} target="_blank" rel="noreferrer">
            {link[1]}
          </Typography.Link>
        ) : (
          token
        ),
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) nodes.push(text.slice(lastIndex));
  return nodes;
}

/** 轻量 markdown 渲染：标题 / 无序与有序列表 / 代码块 / 引用 / 段落 / 行内加粗、代码、链接 */
function ReleaseBody({ body }: { body: string }) {
  const blocks: ReactNode[] = [];
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  let i = 0;
  let blockKey = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    const fence = /^```/.exec(line);
    if (fence) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(
        <pre
          key={blockKey++}
          className="my-2 overflow-x-auto rounded bg-black/5 p-3 text-xs leading-relaxed dark:bg-white/10"
        >
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      blocks.push(
        <div
          key={blockKey++}
          className={
            level <= 1
              ? "mt-1 mb-1.5 text-base font-semibold"
              : level === 2
                ? "mt-1 mb-1.5 text-sm font-semibold"
                : "mt-1 mb-1 text-sm font-medium"
          }
        >
          {renderInline(heading[2], `h-${blockKey}`)}
        </div>,
      );
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push(<div key={blockKey++} className="my-3 h-px bg-black/10 dark:bg-white/15" />);
      i++;
      continue;
    }
    const bullet = /^\s*[-*+]\s+/;
    if (bullet.test(line)) {
      const items: string[] = [];
      while (i < lines.length && bullet.test(lines[i])) {
        items.push(lines[i].replace(bullet, ""));
        i++;
      }
      blocks.push(
        <ul key={blockKey++} className="my-1 list-disc pl-5 text-sm leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ul-${blockKey}-${idx}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    const ordered = /^\s*\d+\.\s+/;
    if (ordered.test(line)) {
      const items: string[] = [];
      while (i < lines.length && ordered.test(lines[i])) {
        items.push(lines[i].replace(ordered, ""));
        i++;
      }
      blocks.push(
        <ol key={blockKey++} className="my-1 list-decimal pl-5 text-sm leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline(item, `ol-${blockKey}-${idx}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^```/.test(lines[i]) &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !bullet.test(lines[i]) &&
      !ordered.test(lines[i]) &&
      !/^(-{3,}|\*{3,})$/.test(lines[i].trim())
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={blockKey++} className="my-1 text-sm leading-relaxed">
        {renderInline(para.join(" "), `p-${blockKey}`)}
      </p>,
    );
  }
  return <div className="[&>:first-child]:mt-0 [&>:last-child]:mb-0">{blocks}</div>;
}

function formatPublishedAt(value: string): string {
  if (!value) return "";
  const parsed = dayjs(value);
  return parsed.isValid() ? parsed.format("YYYY-MM-DD HH:mm") : value;
}

export function ReleaseNotes() {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ReleasesPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (targetPage: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/releases?page=${targetPage}`, { cache: "no-store" });
      const payload = (await res.json()) as ReleasesPage & { error?: { message?: string } };
      if (!res.ok) throw new Error(payload?.error?.message ?? "更新日志加载失败");
      setData(payload);
      setPage(payload.page);
    } catch (e) {
      setError((e as Error).message || "更新日志加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load(1);
  }, [load]);

  if (loading && !data) {
    return (
      <div className="flex justify-center py-16">
        <Spin />
      </div>
    );
  }

  if (error) {
    return (
      <Alert
        type="error"
        showIcon
        message={error}
        description={
          <Typography.Link href={`${REPO_HOME}/-/releases`} target="_blank" rel="noreferrer">
            前往仓库查看发布记录
          </Typography.Link>
        }
        action={
          <Button size="small" loading={loading} onClick={() => void load(page)}>
            重试
          </Button>
        }
      />
    );
  }

  const items: ReleaseItem[] = data?.items ?? [];
  if (items.length === 0) {
    return <Empty description="暂无更新日志" />;
  }

  return (
    <Spin spinning={loading}>
      <div className="flex flex-col gap-4">
        {items.map((item) => (
          <div key={item.tag} className="rounded-md border border-black/10 p-4 dark:border-white/15">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <Typography.Link href={item.url} target="_blank" rel="noreferrer" strong>
                {item.tag}
              </Typography.Link>
              {item.is_latest && <Tag color="green">最新</Tag>}
              {item.is_prerelease && <Tag color="orange">预发布</Tag>}
              <span className="text-xs text-black/45 dark:text-white/45">
                {formatPublishedAt(item.published_at)}
              </span>
            </div>
            {item.body.trim() ? (
              <ReleaseBody body={item.body} />
            ) : (
              <Typography.Text type="secondary">该版本暂无更新说明</Typography.Text>
            )}
          </div>
        ))}
      </div>
      {data && data.total > data.page_size && (
        <div className="mt-4 flex justify-end">
          <Pagination
            current={data.page}
            pageSize={data.page_size}
            total={data.total}
            showSizeChanger={false}
            onChange={(nextPage) => void load(nextPage)}
          />
        </div>
      )}
    </Spin>
  );
}
