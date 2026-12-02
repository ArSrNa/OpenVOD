// /api/admin/jobs/{id}/stop：取消转码任务（spec.md §5.1；2026-11-12 起执行中也可立即打断）
//   QUEUED / 租约已过期（worker 失联）：直接置 CANCELLED；
//   租约有效（worker 正在执行）：写 cancel_requested_at 取消请求，worker 2s 内轮询到即杀 ffmpeg / 中止拉源并收尾。
//   落 audit_logs（transcode.stop）。
import { after, NextRequest, NextResponse } from "next/server";
import { buildTranscodePayload } from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { jobsHub } from "@/lib/jobs-live";
import {
  getTranscodeJobHookSnapshot,
  stopTranscodeJob,
  transcodeErrorResponse,
} from "@/lib/transcode";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    const result = await stopTranscodeJob(id);
    jobsHub.poke(); // 「转码任务」页的 SSE 立即推送新状态
    await auditAction(req, session, "transcode.stop", id, {
      status: result.status,
      cancelling: result.cancelling,
    });
    // 执行中的取消由 worker 收尾后派发；排队 / 租约过期的任务这里已经置 CANCELLED，需要补发
    if (result.status === "CANCELLED" && !result.cancelling) {
      after(async () => {
        const snapshot = await getTranscodeJobHookSnapshot(id);
        if (!snapshot) return;
        await dispatchHookEvent(
          "transcode.cancelled",
          buildTranscodePayload({
            event: "transcode.cancelled",
            jobId: snapshot.jobId,
            jobStatus: "CANCELLED",
            mediaId: snapshot.mediaId,
            mediaTitle: snapshot.mediaTitle,
            mediaType: snapshot.mediaType,
            templateId: snapshot.templateId,
            templateName: snapshot.templateName,
            attempt: snapshot.attempt,
            error: "cancelled",
          }),
        ).catch((e) =>
          console.error("[hooks] transcode.cancelled 派发失败:", (e as Error).message),
        );
      });
    }
    return apiJson(result);
  } catch (e) {
    return transcodeErrorResponse(e);
  }
}
