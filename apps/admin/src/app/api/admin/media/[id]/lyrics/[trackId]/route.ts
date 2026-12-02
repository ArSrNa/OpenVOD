// /api/admin/media/{id}/lyrics/{trackId}：歌词轨元信息更新 / 删除（ADR-0024）
import { after, NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { deleteLyrics, lyricsErrorResponse, updateLyrics } from "@/lib/lyrics";
import { dispatchMediaHookEvent } from "@/lib/media-hook-events";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string; trackId: string }> };

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id, trackId } = await ctx.params;
    const item = await updateLyrics(id, trackId, await req.json().catch(() => null));
    await auditAction(req, session, "lyrics.update", id, { track_id: trackId });
    after(() =>
      dispatchMediaHookEvent("media.lyrics.changed", id, {
        lyrics: {
          action: "updated",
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

export async function DELETE(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id, trackId } = await ctx.params;
    const result = await deleteLyrics(id, trackId);
    await auditAction(req, session, "lyrics.delete", id, { track_id: trackId });
    after(() =>
      dispatchMediaHookEvent("media.lyrics.changed", id, {
        lyrics: {
          action: "deleted",
          track_id: result.id,
          label: result.label,
          is_default: result.is_default,
          bytes: result.bytes,
          content_version: result.content_version,
        },
      }).catch((e) => console.error("[hooks] media.lyrics.changed 派发失败:", (e as Error).message)),
    );
    return apiJson({ id: result.id });
  } catch (e) {
    return lyricsErrorResponse(e);
  }
}
