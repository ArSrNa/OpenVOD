// /api/admin/status-probe：状态探测（ADR-0031）
//   GET  返回开关状态、分发端 / Worker 最新状态与探测历史（数据来自 S3，不查业务表）
//   POST 立即探测一次（需已开启；走与定时循环相同的探测逻辑）
import { NextRequest, NextResponse } from "next/server";
import { apiError, apiJson, getAdminSession, unauthorized } from "@/lib/api";
import { getSettingsSnapshot, settingsErrorResponse } from "@/lib/settings";
import { checkSettingsOrigin } from "@/lib/settings-editor";
import { applyStatusProbeConfig } from "@/lib/status-probe-runner";
import { buildStatusProbeConfig, buildStatusProbeView, clampHistoryHours, runProbeOnce } from "@/lib/status-probe";
import { getStorage } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const snapshot = await getSettingsSnapshot();
    const config = buildStatusProbeConfig(snapshot);
    const storage = config.enabled && config.storageConfigured ? await getStorage() : null;
    await applyStatusProbeConfig(snapshot, { storage });
    const hours = clampHistoryHours(req.nextUrl.searchParams.get("hours") ?? undefined);
    return apiJson(await buildStatusProbeView({ config, storage, hours }));
  } catch (e) {
    return apiError("internal", (e as Error).message, 500);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const session = await getAdminSession(req);
  if (!session) return unauthorized();
  try {
    const snapshot = await getSettingsSnapshot();
    const baseUrl = process.env.CNB_VSCODE_PROXY_URI
      ? process.env.CNB_VSCODE_PROXY_URI.replace(/\{\{port\}\}/gi, process.env.ADMIN_PORT ?? "8787")
      : snapshot.admin.baseUrl;
    checkSettingsOrigin(req, baseUrl);

    const config = buildStatusProbeConfig(snapshot);
    if (!config.enabled) return apiError("bad_request", "请先开启状态探测", 400);
    if (!config.storageConfigured) return apiError("bad_request", "请先完成存储设置", 400);
    const storage = await getStorage();
    await applyStatusProbeConfig(snapshot, { storage });
    await runProbeOnce({ storage, config });
    const hours = clampHistoryHours(req.nextUrl.searchParams.get("hours") ?? undefined);
    return apiJson(await buildStatusProbeView({ config, storage, hours }));
  } catch (e) {
    if (e && typeof e === "object" && "code" in e && "status" in e) return settingsErrorResponse(e);
    return apiError("internal", (e as Error).message, 500);
  }
}
