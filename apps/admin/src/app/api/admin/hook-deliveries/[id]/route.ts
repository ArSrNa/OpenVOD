// /api/admin/hook-deliveries/{id}：交付详情（payload / stdout / stderr，仅管理员可见）
import { NextRequest, NextResponse } from "next/server";
import { apiJson, getAdminSession, unauthorized } from "@/lib/api";
import { getDelivery, hookErrorResponse } from "@/lib/hooks";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const { id } = await ctx.params;
    return apiJson({ item: await getDelivery(id) });
  } catch (e) {
    return hookErrorResponse(e);
  }
}
