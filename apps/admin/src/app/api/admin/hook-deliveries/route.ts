// /api/admin/hook-deliveries：交付记录列表 / 清理过期记录（ADR-0027）
//   GET    列表（默认最近 100 条，可按 hook_id / event / status / is_test 过滤）
//   DELETE 删除超过 30 天的记录（管理端维护操作）
import { HOOK_DELIVERY_STATUSES, HOOK_EVENT_NAMES } from "@openvod/shared";
import { NextRequest, NextResponse } from "next/server";
import { apiError, apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { cleanupDeliveries, hookErrorResponse, listDeliveries } from "@/lib/hooks";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  const params = req.nextUrl.searchParams;
  const event = params.get("event");
  const status = params.get("status");
  if (event && !(HOOK_EVENT_NAMES as readonly string[]).includes(event)) {
    return apiError("bad_request", `未知事件：${event}`, 400);
  }
  if (status && !(HOOK_DELIVERY_STATUSES as readonly string[]).includes(status)) {
    return apiError("bad_request", `未知状态：${status}`, 400);
  }
  const isTestRaw = params.get("is_test");
  let isTest: boolean | null = null;
  if (isTestRaw === "1" || isTestRaw === "true") isTest = true;
  else if (isTestRaw === "0" || isTestRaw === "false") isTest = false;
  try {
    return apiJson(
      await listDeliveries({
        hookId: params.get("hook_id"),
        event,
        status,
        isTest,
        limit: Number(params.get("limit") ?? "100") || 100,
      }),
    );
  } catch (e) {
    return hookErrorResponse(e);
  }
}

export async function DELETE(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const result = await cleanupDeliveries();
    await auditAction(req, session, "hook.cleanup", null, { deleted: result.deleted });
    return apiJson(result);
  } catch (e) {
    return hookErrorResponse(e);
  }
}
