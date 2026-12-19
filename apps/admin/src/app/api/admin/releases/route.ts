// GET /api/admin/releases?page=1：更新日志（“关于”页「更新日志」栏目），
// 数据来自 CNB 公开 Releases 页，服务端解析后分页返回，无需配置 Token。
import { NextRequest, NextResponse } from "next/server";
import { apiError, apiJson, getAdminSession, unauthorized } from "@/lib/api";
import { RELEASES_PAGE_SIZE, fetchReleasesPage } from "@/lib/releases";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  const rawPage = req.nextUrl.searchParams.get("page");
  const parsedPage = rawPage ? Number.parseInt(rawPage, 10) : 1;
  const page = Number.isFinite(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  try {
    return apiJson(await fetchReleasesPage(page, RELEASES_PAGE_SIZE));
  } catch (e) {
    console.error("[releases] 获取更新日志失败:", e);
    return apiError("internal", "更新日志获取失败，请前往仓库查看", 502);
  }
}
