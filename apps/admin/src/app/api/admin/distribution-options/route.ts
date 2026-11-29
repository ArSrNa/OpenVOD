// /api/admin/distribution-options：分发策略表单的只读选项（ADR-0022 §7）
//   GET 分类树扁平项（id / name / parent_id / kind / is_system）+ 转码模板（id / name / kind，按分发类型过滤）
//       + 媒资精简项（id / title / status / has_poster），供「指定媒资」选择弹窗
// 只读端点，不提供任何写入口：策略写操作统一走 /api/admin/users 与 /api/admin/users/{id}。
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@openvod/db";
import { apiError, apiJson, getAdminSession, unauthorized } from "@/lib/api";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const db = getDb<any>();
    const [categories, templates, media] = await Promise.all([
      db.mediaCategory.findMany({
        orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        select: { id: true, name: true, parentId: true, isSystem: true, kind: true },
      }),
      db.transcodeTemplate.findMany({
        orderBy: { name: "asc" },
        select: { id: true, name: true, kind: true },
      }),
      db.media.findMany({
        orderBy: { createdAt: "desc" },
        select: { id: true, title: true, status: true, posterKey: true },
      }),
    ]);
    return apiJson({
      categories: (categories as Array<{ id: string; name: string; parentId: string | null; isSystem: boolean; kind: string }>).map(
        (c) => ({ id: c.id, name: c.name, parent_id: c.parentId, kind: c.kind === "AUDIO" ? "AUDIO" : "VIDEO", is_system: c.isSystem }),
      ),
      templates: (templates as Array<{ id: string; name: string; kind: string }>).map((t) => ({
        id: t.id,
        name: t.name,
        kind: t.kind === "AUDIO" ? "AUDIO" : "VIDEO",
      })),
      media: (media as Array<{ id: string; title: string; status: string; posterKey: string | null }>).map(
        (m) => ({ id: m.id, title: m.title, status: m.status, has_poster: Boolean(m.posterKey) }),
      ),
    });
  } catch (e) {
    console.error("[distribution-options] 读取失败:", e);
    return apiError("internal", (e as Error)?.message ?? "读取分发选项失败", 500);
  }
}
