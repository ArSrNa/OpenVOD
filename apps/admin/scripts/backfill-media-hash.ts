// 回填现有媒资的内容哈希（ADR-0032，2026-12-26）
// 用法：
//   bun apps/admin/scripts/backfill-media-hash.ts           只补未写哈希的媒资
//   bun apps/admin/scripts/backfill-media-hash.ts --force   全部重新计算（重测）
// 说明：流式读取 original 对象算 SHA-256 写回 media.content_hash；只补数据，不删任何重复媒资。
// 先完成数据库结构同步（SQLite `db push` / MySQL `migrate deploy`）与运行环境配置（.env）。
import { getDb } from "@openvod/db";
import { STORAGE_PARTITIONS } from "@openvod/shared";
import { hashStorageObject } from "../src/lib/media-hash";
import { getStorage } from "../src/lib/storage";

interface MediaRow {
  id: string;
  title: string;
  sourceKey: string | null;
  contentHash: string | null;
}

const force = process.argv.includes("--force");
const db = getDb<any>();
const storage = await getStorage();

const rows: MediaRow[] = await db.media.findMany({
  where: force ? {} : { contentHash: null },
  select: { id: true, title: true, sourceKey: true, contentHash: true },
  orderBy: { createdAt: "asc" },
});

const originals = await storage.listObjects(`${STORAGE_PARTITIONS.original}/`);
const originalById = new Map<string, string>();
for (const o of originals) {
  const m = /^original\/(\d+)\.[a-z0-9]{1,10}$/i.exec(o.key);
  if (m) originalById.set(m[1], o.key);
}

let processed = 0;
let missing = 0;
let failed = 0;
const hashToIds = new Map<string, string[]>();
const titleById = new Map<string, string>();

for (const row of rows) {
  titleById.set(row.id, row.title);
  const key = row.sourceKey ?? originalById.get(row.id) ?? null;
  if (!key || !(await storage.stat(key).catch(() => null))) {
    missing += 1;
    console.warn(`[backfill] 跳过 ${row.id}：original 对象不存在`);
    continue;
  }
  try {
    const hash = await hashStorageObject(storage, key);
    await db.media.update({
      where: { id: row.id },
      data: { contentHash: hash, ...(row.sourceKey ? {} : { sourceKey: key }) },
    });
    processed += 1;
    const ids = hashToIds.get(hash);
    if (ids) ids.push(row.id);
    else hashToIds.set(hash, [row.id]);
    console.log(`[backfill] ${row.id} ${hash}`);
  } catch (e) {
    failed += 1;
    console.error(`[backfill] ${row.id} 失败：${(e as Error).message}`);
  }
}

const duplicateGroups = [...hashToIds.entries()].filter(([, ids]) => ids.length > 1);
if (duplicateGroups.length) {
  console.warn(`[backfill] 发现 ${duplicateGroups.length} 组内容相同的媒资（未自动删除，请人工确认）：`);
  for (const [hash, ids] of duplicateGroups) {
    console.warn(
      `  ${hash}: ${ids.map((id) => `${id}（${titleById.get(id) ?? ""}）`).join(", ")}`,
    );
  }
}

console.log(
  `[backfill] 完成：已写入 ${processed}，缺少原文件 ${missing}，失败 ${failed}` +
    (duplicateGroups.length ? `，重复 ${duplicateGroups.length} 组` : ""),
);
process.exit(failed > 0 ? 1 : 0);
