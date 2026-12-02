// POST /api/admin/media/upload/abort  { id, reason? }
// 直传清理（ADR-0005 上传路径）：取消 / 失败后丢弃占位行与残留对象，避免半截媒资长期占位。
// 已产生转码产物时拒绝（409）——此时媒资已成立，应当走 DELETE /api/admin/media/{id}。
// ADR-0027：reason 缺省 / cancelled → media.upload.aborted；其它原因 → media.upload.failed。
import { after, NextRequest, NextResponse } from "next/server";
import { buildUploadPayload } from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";
import { apiError, apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { abortUpload, mediaErrorResponse } from "@/lib/media";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  const body = (await req.json().catch(() => null)) as
    | { id?: unknown; reason?: unknown }
    | null;
  const id = typeof body?.id === "string" ? body.id : "";
  if (!id) return apiError("bad_request", "缺少 id", 400);
  const reason =
    typeof body?.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  try {
    const result = await abortUpload(id);
    if (result.aborted) {
      await auditAction(req, session, "media.upload_abort", id, {
        reason: reason || "cancelled",
      });
    }
    if (result.aborted && result.media) {
      const snapshot = result.media;
      const failed = Boolean(reason) && reason !== "cancelled";
      // 快照已在删除前取好；事件在响应发出后执行
      after(() =>
        dispatchHookEvent(
          failed ? "media.upload.failed" : "media.upload.aborted",
          buildUploadPayload({
            event: failed ? "media.upload.failed" : "media.upload.aborted",
            mediaId: snapshot.id,
            title: snapshot.title,
            mediaType: snapshot.type,
            sourceKey: snapshot.sourceKey,
            error: failed ? reason : null,
          }),
        ).catch((e) => console.error("[hooks] upload abort 事件派发失败:", (e as Error).message)),
      );
    }
    // 响应体保持原契约 { aborted }
    return apiJson({ aborted: result.aborted });
  } catch (e) {
    return mediaErrorResponse(e);
  }
}
