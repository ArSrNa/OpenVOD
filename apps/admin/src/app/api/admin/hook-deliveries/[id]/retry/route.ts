// /api/admin/hook-deliveries/{id}/retry：手动重试（ADR-0027）
// 复制原 payload 追加新记录，使用 Hook 当前脚本与执行身份；Hook 已删除 / 停用时拒绝。
import { NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { hookErrorResponse, retryDelivery } from "@/lib/hooks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    const item = await retryDelivery(id);
    await auditAction(req, session, "hook.retry", id, {
      event: item.event,
      status: item.status,
      attempt: item.attempt,
    });
    return apiJson({ item });
  } catch (e) {
    return hookErrorResponse(e);
  }
}
