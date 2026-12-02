// /api/admin/hooks/{id}：详情 / 更新 / 删除（ADR-0027）
//   PATCH 部分字段（含启用开关）；DELETE 后交付历史保留（hook_id 置空、名称快照仍在）
import { NextRequest, NextResponse } from "next/server";
import { apiJson, auditAction, getAdminSession, unauthorized } from "@/lib/api";
import { deleteHook, getHook, hookErrorResponse, updateHook } from "@/lib/hooks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    return apiJson({ item: await getHook(id) });
  } catch (e) {
    return hookErrorResponse(e);
  }
}

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    const body = await req.json().catch(() => null);
    const item = await updateHook(id, body);
    await auditAction(req, session, "hook.update", id, {
      name: item.name,
      events: item.events,
      enabled: item.enabled,
    });
    return apiJson({ item });
  } catch (e) {
    return hookErrorResponse(e);
  }
}

export async function DELETE(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    const result = await deleteHook(id);
    await auditAction(req, session, "hook.delete", id);
    return apiJson(result);
  } catch (e) {
    return hookErrorResponse(e);
  }
}
