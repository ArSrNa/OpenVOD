// /api/admin/media/batch：媒资批量操作（管理端列表勾选后使用）
//   DELETE 批量删除：{ ids[] }（≤200）；逐条调用 deleteMedia，失败项在 failed 里回报
//   PATCH  批量修改：
//           { field: "category", ids[], category_id }
//             逐条重算 custom_data 投影并写 metadata/{id}/custom.json；category_id = null 迁回默认分类「其他」
//           { field: "custom_metadata", ids[], custom_metadata, overwrite? }
//             逐条写入独立自定义元数据（默认合并写入，overwrite = true 整体替换）
import { after, NextRequest, NextResponse } from "next/server";
import {
  BatchDeleteMediaRequest,
  BatchUpdateMediaRequest,
  z,
} from "@openvod/contracts";
import { buildUploadPayload } from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";
import { apiError, apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { deleteMedia, mediaErrorResponse, updateMediaMetadata } from "@/lib/media";
import { dispatchMediaHookEvent } from "@/lib/media-hook-events";

export const dynamic = "force-dynamic";

interface BatchFailed {
  id: string;
  message: string;
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  const path = issue?.path?.length ? `${issue.path.join(".")}: ` : "";
  return `${path}${issue?.message ?? "请求体校验失败"}`;
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const parsed = BatchDeleteMediaRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return apiError("bad_request", firstIssue(parsed.error), 400);
    const ids = [...new Set(parsed.data.ids)];
    const deleted: string[] = [];
    const failed: BatchFailed[] = [];
    const snapshots: Array<NonNullable<Awaited<ReturnType<typeof deleteMedia>>["media"]>> = [];
    for (const id of ids) {
      try {
        const result = await deleteMedia(id);
        deleted.push(id);
        if (result.media) snapshots.push(result.media);
      } catch (e) {
        failed.push({ id, message: e instanceof Error ? e.message : "删除失败" });
      }
    }
    await auditAction(req, session, "media.batch_delete", null, {
      ids,
      deleted,
      failed,
    });
    if (snapshots.length) {
      after(() =>
        Promise.allSettled(
          snapshots.map((snapshot) =>
            dispatchHookEvent(
              "media.deleted",
              buildUploadPayload({
                event: "media.deleted",
                mediaId: snapshot.id,
                title: snapshot.title,
                mediaType: snapshot.type,
                sourceKey: snapshot.sourceKey,
              }),
            ),
          ),
        ).then((results) => {
          for (const r of results) {
            if (r.status === "rejected") {
              console.error("[hooks] media.deleted 派发失败:", (r.reason as Error)?.message);
            }
          }
        }),
      );
    }
    return apiJson({ deleted, failed });
  } catch (e) {
    return mediaErrorResponse(e);
  }
}

export async function PATCH(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const parsed = BatchUpdateMediaRequest.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return apiError("bad_request", firstIssue(parsed.error), 400);
    const data = parsed.data;
    const ids = [...new Set(data.ids)];
    const updated: string[] = [];
    const failed: BatchFailed[] = [];
    if (data.field === "category") {
      for (const id of ids) {
        try {
          await updateMediaMetadata(id, { categoryId: data.category_id });
          updated.push(id);
        } catch (e) {
          failed.push({ id, message: e instanceof Error ? e.message : "分类修改失败" });
        }
      }
      await auditAction(req, session, "media.batch_category_update", null, {
        ids,
        category_id: data.category_id,
        updated,
        failed,
      });
      if (updated.length) {
        after(() =>
          Promise.allSettled(
            updated.map((id) =>
              dispatchMediaHookEvent("media.updated", id, { changes: ["category_id"] }),
            ),
          ),
        );
      }
    } else {
      for (const id of ids) {
        try {
          await updateMediaMetadata(id, {
            customMetadata: data.custom_metadata,
            customMetadataMerge: !data.overwrite,
          });
          updated.push(id);
        } catch (e) {
          failed.push({ id, message: e instanceof Error ? e.message : "自定义元数据修改失败" });
        }
      }
      await auditAction(req, session, "media.batch_custom_metadata_update", null, {
        ids,
        overwrite: data.overwrite,
        keys: Object.keys(data.custom_metadata),
        updated,
        failed,
      });
      if (updated.length) {
        after(() =>
          Promise.allSettled(
            updated.map((id) =>
              dispatchMediaHookEvent("media.updated", id, { changes: ["custom_metadata"] }),
            ),
          ),
        );
      }
    }
    return apiJson({ updated, failed });
  } catch (e) {
    return mediaErrorResponse(e);
  }
}
