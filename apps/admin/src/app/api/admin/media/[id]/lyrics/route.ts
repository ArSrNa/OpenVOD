// /api/admin/media/{id}/lyrics：TTML 歌词轨列表 / 新建（ADR-0024）
//   GET  轨道列表 + 对象存在性
//   POST 新建：query label / is_default，请求体为 TTML 原文（原样存储）
import { after, NextRequest, NextResponse } from "next/server";
import { apiError, apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { createLyrics, lyricsErrorResponse, listLyrics } from "@/lib/lyrics";
import { dispatchMediaHookEvent } from "@/lib/media-hook-events";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  if (!(await getAdminSession(req))) return unauthorized();
  try {
    return apiJson(await listLyrics((await ctx.params).id));
  } catch (e) {
    return lyricsErrorResponse(e);
  }
}

export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  if (!req.body) return apiError("bad_request", "请求体为空（应携带 TTML 歌词文件）", 400);
  try {
    const { id } = await ctx.params;
    const params = req.nextUrl.searchParams;
    const filename = (params.get("filename") ?? "").trim();
    if (filename && !filename.toLowerCase().endsWith(".ttml")) {
      return apiError("bad_request", "仅接受 .ttml 格式的歌词文件", 400);
    }
    const item = await createLyrics(id, {
      label: params.get("label") ?? "",
      isDefault: ["true", "1"].includes((params.get("is_default") ?? "").trim().toLowerCase()),
      bytes: new Uint8Array(await req.arrayBuffer()),
      createdBy: session.user.id,
    });
    await auditAction(req, session, "lyrics.create", id, { track_id: item.id, label: item.label });
    after(() =>
      dispatchMediaHookEvent("media.lyrics.changed", id, {
        lyrics: {
          action: "created",
          track_id: item.id,
          label: item.label,
          is_default: item.is_default,
          bytes: item.bytes,
          content_version: item.content_version,
        },
      }).catch((e) => console.error("[hooks] media.lyrics.changed 派发失败:", (e as Error).message)),
    );
    return apiJson({ item }, 201);
  } catch (e) {
    return lyricsErrorResponse(e);
  }
}
