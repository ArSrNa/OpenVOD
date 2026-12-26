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

/** 当前循环的令牌；null = 没在跑。用令牌而非布尔量，才能「停掉再启动」。 */
let loopToken: object | null = null;
/** 上一轮循环还没退出的 Promise；重启前等它收尾，避免两轮循环短暂并存。 */
let loopDone: Promise<void> | null = null;
/** ffmpeg / DB 自检是异步的，多个请求同时触发只跑一次启动流程。 */
let starting: Promise<void> | null = null;
/** 每次 stop 递增，作废还在自检中的启动，防止它把已切回 worker 的循环又拉起来。 */
let generation = 0;

export interface RunnerSyncDeps {
  readExecutor: () => Promise<string>;
  start: () => Promise<void>;
  stop: () => void;
}

const liveSyncDeps = (): RunnerSyncDeps => ({
  readExecutor: () => resolvePlain(SETTING_KEYS.transcodeExecutor),
  start: startAdminTranscodeRunner,
  stop: stopAdminTranscodeRunner,
});

/**
 * 把本地执行器对齐到当前开关（ADR-0029）：任务发起、设置保存、进程启动都调它。
 * 进程启动时是 worker 不代表永远是 worker——页面切到 admin 后 notifyWorkerWake 会跳过 worker，
 * 本地执行器必须立刻顶上，否则队列没有任何消费者，任务永远停在 QUEUED。
 */
export async function syncAdminTranscodeRunner(deps: RunnerSyncDeps = liveSyncDeps()): Promise<void> {
  const raw = await deps.readExecutor().catch(() => "worker");
  if (parseTranscodeExecutor(raw) === "admin") await deps.start();
  else deps.stop();
}

type TranscodeExecutor = "worker" | "admin";

/** 未知值一律回落 worker，避免误把任务留在没人认领的 admin 进程里。 */
export function parseTranscodeExecutor(raw: string | undefined): TranscodeExecutor {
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
    getStream: (key) => getStorage().then((s) => s.getStream(key)),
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

/**
 * instrumentation / syncAdminTranscodeRunner 调用；重复调用幂等，不会起第二个循环。
 * 自检期间被 stop（开关切回 worker）会作废本次启动，避免两个执行方并存。
 */
export async function startAdminTranscodeRunner(): Promise<void> {
  if (loopToken) return;
  if (starting) return starting;
  starting = (async () => {
    const myGeneration = generation;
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
    if (generation !== myGeneration || loopToken) return;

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

    // 上一轮 stop 后可能还在跑当前任务，等它收完再启动，保证进程内始终单实例串行（ADR-0029 §2）。
    if (loopDone) await loopDone.catch(() => undefined);
    if (generation !== myGeneration || loopToken) return;

    const token = {};
    loopToken = token;
    console.log(`[admin] 本地转码执行器已启动（单实例、串行；任务目录 ${jobsRoot}）`);
    const done = (async () => {
      let currentMode: TranscodeExecutor = mode;
      try {
        while (loopToken === token) {
          // 运行中切回 worker（改了 env 或绕过页面写库）也要自停，不能只靠调用方通知。
          currentMode = parseTranscodeExecutor(
            await resolvePlain(SETTING_KEYS.transcodeExecutor).catch(() => currentMode),
          );
          if (currentMode !== "admin") break;

          const current = await getSettingsSnapshot().catch(() => snapshot);
          const deps: TranscodeRunnerDeps = {
            ...baseDeps,
            leaseMs: current.worker.leaseMs,
            maxAttempts: current.worker.maxAttempts,
          };
          await drainTranscode(deps, { isRunning: () => loopToken === token }).catch((e) =>
            console.error("[admin] 本地转码循环出错：", (e as Error).message),
          );
          if (loopToken === token) await sleep(current.worker.pollIntervalMs);
        }
      } finally {
        if (loopToken === token) loopToken = null;
        console.log("[admin] 本地转码执行器已停止");
      }
    })();
    loopDone = done;
    void done.then(() => {
      if (loopDone === done) loopDone = null;
    });
  })().finally(() => {
    starting = null;
  });
  return starting;
}

/** 不再认领新任务；当前任务跑完当前档位后收尾。开关切回 worker 时由 sync 调用。 */
export function stopAdminTranscodeRunner(): void {
  generation++;
  loopToken = null;
}
