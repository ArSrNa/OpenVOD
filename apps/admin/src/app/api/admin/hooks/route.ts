// /api/admin/hooks：生命周期 Hook 列表 / 新建（ADR-0027）
// 仅管理端会话可访问；所有写操作进 audit_logs，审计详情不记录脚本正文。
import { NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { createHook, hookErrorResponse, listHooks } from "@/lib/hooks";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    return apiJson(await listHooks());
  } catch (e) {
    return hookErrorResponse(e);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const body = await req.json().catch(() => null);
    const item = await createHook(body, session.user.id);
    await auditAction(req, session, "hook.create", item.id, {
      name: item.name,
      events: item.events,
    });
    return apiJson({ item }, 201);
  } catch (e) {
    return hookErrorResponse(e);
  }
}
