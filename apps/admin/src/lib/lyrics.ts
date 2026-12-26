// TTML 歌词轨的生产依赖（Prisma + 对象存储）与业务编排（ADR-0024）。
// 与字幕分开：多轨按独立 id 区分，不按语言；内容原样存 TTML，由播放器侧 AMLL 解析。
import {
  LYRICS_CONTENT_TYPE,
  LYRICS_LABEL_MAX,
  LYRICS_MAX_BYTES,
  LYRICS_TRACK_ID_PATTERN,
  MEDIA_ID_PATTERN,
  STORAGE_KEYS,
  generateLyricsTrackId,
} from "@openvod/shared";
import { getDb } from "@openvod/db";
import { NextResponse } from "next/server";
import { apiError } from "./envelope";
import { getStorage } from "./storage";
import { TtmlError, validateTtmlText } from "./ttml";

const db = (): any => getDb<any>();

export class LyricsError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

interface LyricsRow {
  id: string;
  mediaId: string;
  label: string;
  isDefault: boolean;
  status: string;
  storageKey: string;
  bytes: number;
  contentVersion: number;
  createdAt: Date;
  updatedAt: Date;
}

function mapRow(r: any): LyricsRow {
  return {
    id: r.id,
    mediaId: r.mediaId,
    label: r.label,
    isDefault: r.isDefault,
    status: r.status,
    storageKey: r.storageKey,
    bytes: r.bytes,
    contentVersion: r.contentVersion,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

function assertMediaId(id: string): void {
  if (!MEDIA_ID_PATTERN.test(id)) throw new LyricsError("not_found", `媒资不存在：${id}`, 404);
}
function assertTrackId(id: string): void {
  if (!LYRICS_TRACK_ID_PATTERN.test(id)) throw new LyricsError("not_found", `歌词轨道不存在：${id}`, 404);
}

async function toDto(row: LyricsRow) {
  const storage = await getStorage().catch(() => null);
  return {
    id: row.id,
    label: row.label,
    is_default: row.isDefault,
    status: row.status as "PROCESSING" | "READY" | "FAILED",
    bytes: row.bytes,
    content_version: row.contentVersion,
    storage_key: row.storageKey,
    storage_ok: storage ? Boolean(await storage.stat(row.storageKey).catch(() => null)) : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function validateTtml(text: string): string {
  try {
    return validateTtmlText(text);
  } catch (e) {
    if (e instanceof TtmlError) throw new LyricsError("bad_request", e.message, 400);
    throw e;
  }
}

async function mediaExists(mediaId: string): Promise<boolean> {
  return Boolean(await db().media.findUnique({ where: { id: mediaId }, select: { id: true } }));
}

export async function listLyrics(mediaId: string) {
  assertMediaId(mediaId);
  if (!(await mediaExists(mediaId))) throw new LyricsError("not_found", `媒资不存在：${mediaId}`, 404);
  const rows = (await db().mediaLyrics.findMany({
    where: { mediaId },
    orderBy: [{ isDefault: "desc" }, { createdAt: "asc" }],
  })) as any[];
  return { items: await Promise.all(rows.map((r) => toDto(mapRow(r)))) };
}

export async function createLyrics(mediaId: string, input: { label: string; isDefault: boolean; bytes: Uint8Array; createdBy: string }) {
  assertMediaId(mediaId);
  if (!(await mediaExists(mediaId))) throw new LyricsError("not_found", `媒资不存在：${mediaId}`, 404);
  if (!input.bytes.length) throw new LyricsError("bad_request", "歌词文件为空", 400);
  if (input.bytes.length > LYRICS_MAX_BYTES) throw new LyricsError("bad_request", "歌词文件过大", 400);
  const label = input.label.trim();
  if (!label || label.length > LYRICS_LABEL_MAX) throw new LyricsError("bad_request", "展示名非法", 400);
  const text = new TextDecoder("utf-8", { fatal: true });
  let decoded: string;
  try {
    decoded = validateTtml(text.decode(input.bytes));
  } catch (e) {
    if (e instanceof LyricsError) throw e;
    throw new LyricsError("bad_request", "歌词文件不是合法 UTF-8 编码", 400);
  }
  const id = generateLyricsTrackId();
  const storageKey = STORAGE_KEYS.proceedLyrics(mediaId, id);
  const storage = await getStorage();
  await storage.put(storageKey, new TextEncoder().encode(decoded), LYRICS_CONTENT_TYPE);
  try {
    const row = await db().$transaction(async (tx: any) => {
      if (input.isDefault) {
        await tx.mediaLyrics.updateMany({ where: { mediaId }, data: { isDefault: false } });
      }
      return tx.mediaLyrics.create({
        data: {
          id,
          mediaId,
          label,
          isDefault: input.isDefault,
          status: "READY",
          storageKey,
          bytes: input.bytes.length,
          createdBy: input.createdBy,
        },
      });
    });
    return await toDto(mapRow(row));
  } catch (e) {
    await storage.delete(storageKey).catch(() => {});
    throw e;
  }
}

export async function updateLyrics(mediaId: string, trackId: string, body: unknown) {
  assertMediaId(mediaId);
  assertTrackId(trackId);
  const row = await db().mediaLyrics.findFirst({ where: { id: trackId, mediaId } });
  if (!row) throw new LyricsError("not_found", `歌词轨道不存在：${trackId}`, 404);
  const input = body as { label?: string; is_default?: boolean };
  const data: Record<string, unknown> = {};
  if (input.label !== undefined) {
    const label = input.label.trim();
    if (!label || label.length > LYRICS_LABEL_MAX) throw new LyricsError("bad_request", "展示名非法", 400);
    data.label = label;
  }
  if (input.is_default !== undefined) {
    if (typeof input.is_default !== "boolean") throw new LyricsError("bad_request", "is_default 必须是布尔值", 400);
    data.isDefault = input.is_default;
  }
  if (!Object.keys(data).length) throw new LyricsError("bad_request", "没有需要更新的字段", 400);
  const updated = await db().$transaction(async (tx: any) => {
    if (input.is_default === true) {
      await tx.mediaLyrics.updateMany({ where: { mediaId, NOT: { id: trackId } }, data: { isDefault: false } });
    }
    return tx.mediaLyrics.update({ where: { id: trackId }, data });
  });
  return await toDto(mapRow(updated));
}

export async function replaceLyricsContent(mediaId: string, trackId: string, bytes: Uint8Array) {
  assertMediaId(mediaId);
  assertTrackId(trackId);
  const row = await db().mediaLyrics.findFirst({ where: { id: trackId, mediaId } });
  if (!row) throw new LyricsError("not_found", `歌词轨道不存在：${trackId}`, 404);
  if (!bytes.length || bytes.length > LYRICS_MAX_BYTES) throw new LyricsError("bad_request", "歌词文件为空或过大", 400);
  let decoded: string;
  try {
    decoded = validateTtml(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (e) {
    if (e instanceof LyricsError) throw e;
    throw new LyricsError("bad_request", "歌词文件不是合法 UTF-8 编码", 400);
  }
  await (await getStorage()).put(row.storageKey, new TextEncoder().encode(decoded), LYRICS_CONTENT_TYPE);
  const updated = await db().mediaLyrics.update({
    where: { id: trackId },
    data: { bytes: bytes.length, contentVersion: { increment: 1 } },
  });
  return await toDto(mapRow(updated));
}

export async function readLyricsContent(mediaId: string, trackId: string): Promise<{ row: LyricsRow; body: Uint8Array }> {
  assertMediaId(mediaId);
  assertTrackId(trackId);
  const row = await db().mediaLyrics.findFirst({ where: { id: trackId, mediaId } });
  if (!row) throw new LyricsError("not_found", `歌词轨道不存在：${trackId}`, 404);
  return { row: mapRow(row), body: await (await getStorage()).get(row.storageKey) };
}

export async function deleteLyrics(mediaId: string, trackId: string) {
  assertMediaId(mediaId);
  assertTrackId(trackId);
  const row = await db().mediaLyrics.findFirst({ where: { id: trackId, mediaId } });
  if (!row) throw new LyricsError("not_found", `歌词轨道不存在：${trackId}`, 404);
  await (await getStorage()).delete(row.storageKey).catch(() => {});
  await db().mediaLyrics.delete({ where: { id: trackId } });
  return {
    id: row.id,
    label: row.label,
    is_default: row.isDefault,
    bytes: row.bytes,
    content_version: row.contentVersion,
  };
}

export function lyricsErrorResponse(e: unknown): NextResponse {
  if (e instanceof LyricsError) return apiError(e.code, e.message, e.status);
  console.error("[lyrics] unexpected error:", e);
  return apiError("internal", (e as Error)?.message ?? "内部错误", 500);
}
