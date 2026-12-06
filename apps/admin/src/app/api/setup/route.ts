// /api/setup：首次启动向导 API（ADR-0015）
//   GET  初始化状态（未完成初始化时开放；已完成返回 403，避免暴露配置细节）
//   POST 完成初始化：写存储 / 播放配置（密钥 MK 封装入库），可选创建首个管理员账号
// 本路由不走 getAdminSession（首次启动时还没有可登录的管理员）；
// 完成后路由即失效（POST 由 completeSetup 的 setup_completed 检查拒绝）。
import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@openvod/db";
import { apiJson, apiError } from "@/lib/api";
import { getAuth } from "@/lib/auth";
import { ensureDatabaseReady, probeDatabase } from "@/lib/database-bootstrap";
import { bootstrapFirstRunPlayback } from "@/lib/first-run-playback";
import {
  completeSetup,
  getMasterKeysDiagnostic,
  getSettingsSnapshot,
  isSetupCompleted,
  settingsErrorResponse,
  type SetupPayload,
} from "@/lib/settings";
// 说明：settingsErrorResponse 内部已处理 SettingsError 映射，路由无需显式 instanceof

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  try {
    // 空库时 system_settings 不存在：先报“数据库未初始化”而不是 500，向导据此进入建表步骤。
    const probe = await probeDatabase();
    if (!probe.ready) {
      const mk = getMasterKeysDiagnostic();
      return apiJson({
        setup_completed: false,
        database_initialized: false,
        database_state: probe.kind,
        database_message: probe.message,
        master_keys_ok: mk.ok,
        master_keys_error: mk.error,
        master_keys_hint: mk.hint,
        master_keys_versions: mk.versions,
        storage_configured: false,
      });
    }
    if (await isSetupCompleted()) {
      return apiError("forbidden", "系统已完成初始化", 403);
    }
    // 环境自检（只报状态与失败原因，不回显任何密钥值）：
    // master_keys_ok=false 时带上 master_keys_error / hint，区分「env 未配置」与「值格式非法」——
    // 两者在旧实现里都只显示为“MASTER_KEYS 未配置”，部署侧难以自查（见 docs/vod/dev-workflow.md §8）
    const mk = getMasterKeysDiagnostic();
    return apiJson({
      setup_completed: false,
      database_initialized: true,
      master_keys_ok: mk.ok,
      master_keys_error: mk.error,
      master_keys_hint: mk.hint,
      master_keys_versions: mk.versions,
      storage_configured: (await getSettingsSnapshot().catch(() => null))?.storage.configured ?? false,
    });
  } catch (e) {
    return settingsErrorResponse(e);
  }
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    // 空库兜底：直接提交向导也先建表，避免只有页面触发过初始化才可用。
    const ready = await ensureDatabaseReady();
    if (!ready.ok) {
      return apiError("internal", `数据库未就绪：${ready.message}`, 500);
    }
    const body = (await req.json().catch(() => null)) as Partial<SetupPayload> | null;
    if (!body) return apiError("bad_request", "请求体必须是 JSON", 400);
    if (!body.s3_endpoint || !body.s3_bucket || !body.s3_access_key_id || !body.s3_secret_access_key) {
      return apiError("bad_request", "对象存储必填项缺失（端点 / 桶 / AccessKeyID / SecretAccessKey）", 400);
    }
    const result = await completeSetup(body as SetupPayload);

    // 可选：创建首个管理员（email + password ≥8 位；失败不回滚初始化，错误信息返回给向导展示）
    let adminError: string | null = null;
    if (body.admin_email && body.admin_password) {
      try {
        const db = getDb<any>();
        const existing: number = await db.adminUser.count();
        if (existing === 0) {
          const auth = await getAuth();
          await auth.api.signUpEmail({
            body: {
              email: body.admin_email.trim(),
              password: body.admin_password,
              name: body.admin_name?.trim() || body.admin_email.split("@")[0],
            },
          });
        }
      } catch (e) {
        adminError = (e as Error).message;
      }
    }
    // 首次启动自动准备播放链路：JWT 签名密钥 + 默认播放账号 + 管理端预览配置。
    // 失败不回滚初始化，凭据只在本次响应里返回一次。
    let playbackAccount: Awaited<ReturnType<typeof bootstrapFirstRunPlayback>> = null;
    let playbackError: string | null = null;
    try {
      playbackAccount = await bootstrapFirstRunPlayback();
    } catch (e) {
      console.error("[setup] 首次启动播放链路准备失败:", e);
      playbackError = "自动准备失败";
    }
    return apiJson({
      ...result,
      admin_error: adminError,
      playback_account: playbackAccount,
      playback_error: playbackError,
    });
  } catch (e) {
    return settingsErrorResponse(e);
  }
}
