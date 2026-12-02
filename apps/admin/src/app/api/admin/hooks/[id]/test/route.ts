// /api/admin/hooks/{id}/test：用事件注册表的 mock payload 真实执行一次脚本（ADR-0027）
// 写一条 is_test=true 的交付记录；执行前前端必须提示「会真实执行脚本，可能发出 webhook」。
import { NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { hookErrorResponse, testHookById } from "@/lib/hooks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    const body = await req.json().catch(() => null);
    const item = await testHookById(id, body);
    await auditAction(req, session, "hook.test", id, {
      event: item.event,
      status: item.status,
      exit_code: item.exit_code,
    });
    return apiJson({ item });
  } catch (e) {
    return hookErrorResponse(e);
  }
}
