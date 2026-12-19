// 认领 → 执行 → 状态收尾 → Hook 派发的公共循环（ADR-0008 / ADR-0027 / ADR-0029）。
// worker 的 resident / http / invoked 与 admin 本地模式都调用这里，避免两份逻辑漂移。
// 依赖全部注入：谁执行谁提供存储、密钥、日志前缀；DB 是唯一事实源，HTTP 唤醒只是可丢的信令。
import type { MasterKey } from "@openvod/crypto";
import { buildTranscodePayload } from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";
import type { StorageAdapter } from "@openvod/storage";
import { executeClaimedJob, JobCancelledError, type SourceUrlResolver } from "./executor";
import { createJobLogSink } from "./job-log";
import { createStorageJobLogWriter } from "./log-store";
import type { MediaKeyStore } from "./media-key-store";
import type { MediaStore } from "./media-store";
import type { SettledJob, TranscodeJobRow, TranscodeJobStore } from "./job-store";

export interface TranscodeRunnerDeps {
  jobStore: TranscodeJobStore;
  mediaStore: MediaStore;
  keyStore: MediaKeyStore;
  storage: StorageAdapter;
  /** 取源 URL 解析器；缺省用 storage.presignGet（admin 模式走这条） */
  resolveSourceUrl?: SourceUrlResolver;
  masterKeys?: MasterKey[];
  jobsRoot?: string;
  leaseMs?: number;
  maxAttempts?: number;
  cancelPollMs?: number;
  hlsTimeSec?: number;
  /** 日志前缀，worker / admin；默认 worker */
  label?: string;
  onLog?: (line: string) => void;
}

/** 认领顺带收尾的任务也要发终态事件（ADR-0027）：没有 started Hook 可等，直接派发。 */
async function dispatchSettledHooks(deps: TranscodeRunnerDeps, settled: SettledJob[]): Promise<void> {
  const prefix = deps.label ?? "worker";
  for (const item of settled) {
    try {
      const media = await deps.mediaStore.get(item.job.mediaId).catch(() => null);
      const info = hookTemplateInfo(item.job);
      const event = item.status === "CANCELLED" ? "transcode.cancelled" : "transcode.failed";
      await dispatchHookEvent(
        event,
        buildTranscodePayload({
          event,
          jobId: item.job.id,
          jobStatus: item.status,
          mediaId: item.job.mediaId,
          mediaTitle: media?.title ?? "",
          mediaType: media?.mediaType ?? "",
          templateId: info.templateId,
          templateName: info.templateName,
          attempt: item.job.attempts,
          error: item.error,
        }),
      );
    } catch (e) {
      console.error(`[${prefix}] 收尾任务 ${item.job.id} 的 Hook 派发失败：${(e as Error).message}`);
    }
  }
}

/** 任务快照里的模板 ID / 名称（Hook payload 用；快照损坏时退回任务行） */
function hookTemplateInfo(job: TranscodeJobRow): { templateId: string; templateName: string } {
  const raw = job.templateSnapshot;
  const snapshot = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  return {
    templateId: String(snapshot.template_id ?? job.templateId ?? ""),
    templateName: String(snapshot.name ?? ""),
  };
}

/**
 * 认领并执行一个任务；无可认领任务返回 false。
 * jobId 有值时定向认领（invoked 模式），否则扫队列。
 */
export async function runTranscodeOnce(deps: TranscodeRunnerDeps, jobId?: string): Promise<boolean> {
  const prefix = deps.label ?? "worker";
  const log = (msg: string) => console.log(`[${prefix}] ${msg}`);
  const claim = jobId
    ? await deps.jobStore.claimById(jobId, {
        leaseMs: deps.leaseMs ?? 60_000,
        maxAttempts: deps.maxAttempts ?? 3,
      })
    : await deps.jobStore.claim({
        leaseMs: deps.leaseMs ?? 60_000,
        maxAttempts: deps.maxAttempts ?? 3,
      });

  if (claim.settled.length) await dispatchSettledHooks(deps, claim.settled);
  const job = claim.job;
  if (!job) {
    if (jobId) log(`任务 ${jobId} 不可认领（已终结 / 租约有效 / 超限），跳过`);
    return false;
  }

  const logWriter = createStorageJobLogWriter(deps.storage, job.id);
  const sink = createJobLogSink({
    write: (tail) => logWriter.write(tail),
    onError: (e) => console.warn(`[${prefix}] 日志写入失败：${(e as Error).message}`),
  });
  const say = (msg: string) => {
    log(msg);
    sink.line(msg);
  };
  say(`认领任务 ${job.id}（媒资 ${job.mediaId}，第 ${job.attempts} 次尝试）`);

  // ADR-0027：started 与执行并行；终态事件先 await 它，保证同一任务的开始通知不晚于结束通知。
  const info = hookTemplateInfo(job);
  const mediaPromise = deps.mediaStore.get(job.mediaId).catch(() => null);
  const startedHook = (async () => {
    const media = await mediaPromise;
    await dispatchHookEvent(
      "transcode.started",
      buildTranscodePayload({
        event: "transcode.started",
        jobId: job.id,
        jobStatus: "PROBING",
        mediaId: job.mediaId,
        mediaTitle: media?.title ?? "",
        mediaType: media?.mediaType ?? "",
        templateId: info.templateId,
        templateName: info.templateName,
        attempt: job.attempts,
      }),
    );
  })().catch((e) => console.error(`[${prefix}] transcode.started Hook 失败：${(e as Error).message}`));

  const dispatchTerminal = async (
    event: "transcode.completed" | "transcode.failed" | "transcode.cancelled",
    status: string,
    extra: {
      outputPrefix?: string;
      variants?: Array<{ name: string; width: number; height: number; files: number }>;
      encrypted?: boolean;
      error?: string | null;
    } = {},
  ) => {
    await startedHook;
    try {
      const media = await mediaPromise;
      await dispatchHookEvent(
        event,
        buildTranscodePayload({
          event,
          jobId: job.id,
          jobStatus: status,
          mediaId: job.mediaId,
          mediaTitle: media?.title ?? "",
          mediaType: media?.mediaType ?? "",
          templateId: info.templateId,
          templateName: info.templateName,
          attempt: job.attempts,
          ...extra,
        }),
      );
    } catch (e) {
      console.error(`[${prefix}] ${event} Hook 派发失败：${(e as Error).message}`);
    }
  };

  try {
    const result = await executeClaimedJob(job, {
      jobStore: deps.jobStore,
      mediaStore: deps.mediaStore,
      keyStore: deps.keyStore,
      storage: deps.storage,
      resolveSourceUrl: deps.resolveSourceUrl,
      masterKeys: deps.masterKeys,
      leaseMs: deps.leaseMs,
      jobsRoot: deps.jobsRoot,
      hlsTimeSec: deps.hlsTimeSec,
      log: (msg) => log(msg),
      onLog: (line) => sink.line(line),
    });
    const variants = result.variants.map((v) => `${v.name}(${v.files} 文件)`).join(" / ");
    say(
      `任务 ${job.id} 完成：${variants}${result.encrypted ? "｜AES-128 加密" : ""}` +
        `${result.sourceFallback ? "｜按源规格兜底产出（无降级维度）" : ""}` +
        `｜上传 ${result.uploadedObjects} 个对象` +
        `${result.deletedStaleObjects ? `｜清理旧产物 ${result.deletedStaleObjects} 个` : ""}`,
    );
    await dispatchTerminal("transcode.completed", "DONE", {
      outputPrefix: result.outputPrefix,
      variants: result.variants,
      encrypted: result.encrypted,
    });
  } catch (e) {
    const message = (e as Error).message;
    if (e instanceof JobCancelledError) {
      say(`任务 ${job.id} 已取消：${message}`);
      await deps.jobStore
        .setStatus(job.id, "CANCELLED", {
          lastError: null,
          finishedAt: new Date(),
          leaseUntil: null,
          progress: null,
        })
        .catch((err) => console.error(`[${prefix}] 标记取消状态出错:`, err));
      await dispatchTerminal("transcode.cancelled", "CANCELLED", { error: message || "cancelled" });
    } else {
      say(`任务 ${job.id} 失败：${message}`);
      await deps.jobStore
        .setStatus(job.id, "FAILED", {
          lastError: message,
          finishedAt: new Date(),
          leaseUntil: null,
          progress: null,
        })
        .catch((err) => console.error(`[${prefix}] 标记失败状态出错:`, err));
      await dispatchTerminal("transcode.failed", "FAILED", { error: message });
    }
  } finally {
    await sink.stop();
  }
  return true;
}

export interface DrainTranscodeOptions {
  /** 定向认领的 jobId；为空 = 扫队列直到空（worker http / admin 本地模式） */
  jobIds?: string[];
  /** 停止条件；resident 模式的 SIGTERM / SIGINT 用它退出循环 */
  isRunning?: () => boolean;
  onError?: (e: unknown) => void;
}

/** 一轮 drain：定向任务按序跑完，或扫队列直到无可认领任务。 */
export async function drainTranscode(deps: TranscodeRunnerDeps, opts: DrainTranscodeOptions = {}): Promise<void> {
  const isRunning = opts.isRunning ?? (() => true);
  const prefix = deps.label ?? "worker";
  const onError = opts.onError ?? ((e: unknown) => console.error(`[${prefix}] drain error:`, (e as Error).message));
  const runGuarded = async (id?: string) => {
    try {
      return await runTranscodeOnce(deps, id);
    } catch (e) {
      onError(e);
      return false;
    }
  };
  if (opts.jobIds?.length) {
    for (const id of opts.jobIds) {
      if (!isRunning()) return;
      await runGuarded(id);
    }
    return;
  }
  while (isRunning() && (await runGuarded())) {
    // 串行认领，不做并发（ADR-0029 单实例约束）
  }
}
