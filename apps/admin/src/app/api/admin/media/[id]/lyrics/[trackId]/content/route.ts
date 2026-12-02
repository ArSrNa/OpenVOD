// /api/admin/media/{id}/lyrics/{trackId}/content：歌词原文读取 / 覆盖（ADR-0024）
import { after, NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { lyricsErrorResponse, readLyricsContent, replaceLyricsContent } from "@/lib/lyrics";
import { dispatchMediaHookEvent } from "@/lib/media-hook-events";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; trackId: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  if (!(await getAdminSession(req))) return unauthorized();
  try {
    const { id, trackId } = await ctx.params;
    const { body } = await readLyricsContent(id, trackId);
    // 复制到新的 ArrayBuffer：BodyInit 不接受 ArrayBufferLike 视图
    const bytes = new Uint8Array(body);
    return new NextResponse(bytes, { headers: { "Content-Type": "application/ttml+xml; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    return lyricsErrorResponse(e);
  }
}

export async function PUT(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  if (!req.body) return new NextResponse("请求体为空", { status: 400 });
  try {
    const { id, trackId } = await ctx.params;
    const item = await replaceLyricsContent(id, trackId, new Uint8Array(await req.arrayBuffer()));
    await auditAction(req, session, "lyrics.replace", id, { track_id: trackId });
    after(() =>
      dispatchMediaHookEvent("media.lyrics.changed", id, {
        lyrics: {
          action: "content_replaced",
          track_id: item.id,
          label: item.label,
          is_default: item.is_default,
          bytes: item.bytes,
          content_version: item.content_version,
        },
      }).catch((e) => console.error("[hooks] media.lyrics.changed 派发失败:", (e as Error).message)),
    );
    return apiJson({ item });
  } catch (e) {
    return lyricsErrorResponse(e);
  }
}
