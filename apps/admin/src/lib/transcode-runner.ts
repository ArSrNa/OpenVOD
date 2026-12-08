// 管理端本地转码执行器（ADR-0029）：单实例、串行认领 transcode_jobs。
// worker 模式什么都不做；admin 模式由 Next 进程在后台循环执行，任务事实源仍是 DB。
// 执行体与 Hook 派发复用 @openvod/transcode-runner，和 Worker 行为一致。
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { MasterKey } from "@openvod/crypto";
import { SETTING_KEYS } from "@openvod/shared";
import type { StorageAdapter } from "@openvod/storage";
import { WATERMARK_FONT_FILES, WATERMARK_FONT_ROOT } from "@openvod/transcode";
import {
  createPrismaMediaKeyStore,
  createPrismaMediaStore,
  createPrismaTranscodeJobStore,
  drainTranscode,
  loadMasterKeys,
  type TranscodeRunnerDeps,
} from "@openvod/transcode-runner";
import { getSettingsSnapshot, resolvePlain } from "./settings";
import { getStorage } from "./storage";

const execFileP = promisify(execFile);
let started = false;
let stopping = false;

/** 未知值一律回落 worker，避免误把任务留在没人认领的 admin 进程里。 */
export function parseTranscodeExecutor(raw: string | undefined): "worker" | "admin" {
  return raw?.trim().toLowerCase() === "admin" ? "admin" : "worker";
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });

/**
 * 存储设置可能在运行中变更（getStorage 自带 30s 指纹缓存），所以给执行器传一层薄代理，
 * 每次调用都取当前适配器，避免拿启动时的旧配置写产物。
 */
function liveStorage(): StorageAdapter {
  return {
    put: (key, data, contentType) => getStorage().then((s) => s.put(key, data, contentType)),
    putStream: (key, body, contentType) => getStorage().then((s) => s.putStream(key, body, contentType)),
    get: (key) => getStorage().then((s) => s.get(key)),
    stat: (key) => getStorage().then((s) => s.stat(key)),
    delete: (key) => getStorage().then((s) => s.delete(key)),
    list: (prefix) => getStorage().then((s) => s.list(prefix)),
    listObjects: (prefix) => getStorage().then((s) => s.listObjects(prefix)),
    presignPut: (key, ttlSec) => getStorage().then((s) => s.presignPut(key, ttlSec)),
    presignGet: (key, ttlSec) => getStorage().then((s) => s.presignGet(key, ttlSec)),
  };
}

function checkWatermarkFonts(): void {
  const missing = Object.entries(WATERMARK_FONT_FILES)
    .filter(([, file]) => !existsSync(join(WATERMARK_FONT_ROOT, file)))
    .map(([font, file]) => `${font}→${file}`);
  if (missing.length) {
    console.warn(
      `[admin] 水印字体缺失：${missing.join(", ")}（需保留 fonts-noto-cjk 的三个 ttc）——文字水印会渲染成豆腐块且任务仍报成功`,
    );
  }
}

/** instrumentation 调用；重复调用（开发模式热重载）不会起第二个循环。 */
export async function startAdminTranscodeRunner(): Promise<void> {
  if (started) return;
  const raw = await resolvePlain(SETTING_KEYS.transcodeExecutor).catch(() => "worker");
  const mode = parseTranscodeExecutor(raw);
  if (mode !== "admin") {
    console.log(`[admin] 转码执行方 = ${mode}（本地执行器未启动）`);
    return;
  }

  try {
    await execFileP("ffmpeg", ["-version"], { timeout: 10_000 });
  } catch (e) {
    console.error(`[admin] ffmpeg 不可用，本地转码执行器未启动：${(e as Error).message}`);
    return;
  }
  checkWatermarkFonts();

  const snapshot = await getSettingsSnapshot().catch(() => null);
  if (!snapshot?.storage.configured) {
    console.error("[admin] 对象存储未配置，本地转码执行器未启动（任务仍会留在队列中）");
    return;
  }

  let masterKeys: MasterKey[] | undefined;
  try {
    masterKeys = loadMasterKeys();
  } catch (e) {
    console.warn(`[admin] ${(e as Error).message}——加密转码任务将失败（未加密模板不受影响）`);
  }

  const jobStore = createPrismaTranscodeJobStore();
  const mediaStore = createPrismaMediaStore();
  const keyStore = createPrismaMediaKeyStore();
  const jobsRoot = process.env.ADMIN_JOBS_ROOT?.trim() || join(tmpdir(), "openvod-jobs");
  const baseDeps: TranscodeRunnerDeps = {
    jobStore,
    mediaStore,
    keyStore,
    storage: liveStorage(),
    masterKeys,
    jobsRoot,
    label: "admin",
  };

  started = true;
  console.log(`[admin] 本地转码执行器已启动（单实例、串行；任务目录 ${jobsRoot}）`);
  void (async () => {
    while (!stopping) {
      const current = await getSettingsSnapshot().catch(() => snapshot);
      const deps: TranscodeRunnerDeps = {
        ...baseDeps,
        leaseMs: current.worker.leaseMs,
        maxAttempts: current.worker.maxAttempts,
      };
      await drainTranscode(deps, { isRunning: () => !stopping }).catch((e) =>
        console.error("[admin] 本地转码循环出错：", (e as Error).message),
      );
      if (!stopping) await sleep(current.worker.pollIntervalMs);
    }
    console.log("[admin] 本地转码执行器已停止");
  })();
}

/** 进程退出 / 测试用；不再认领新任务，当前任务跑完当前档位后收尾。 */
export function stopAdminTranscodeRunner(): void {
  stopping = true;
}
