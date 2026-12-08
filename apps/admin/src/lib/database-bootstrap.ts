// 管理端运行时数据库同步：进程启动时执行一次，空库建表、已建表则应用待迁移，
// 避免部署后必须先手工跑迁移；/setup 页同时能看到这一步的日志。
//
// 迁移本身仍由 packages/db 的 Prisma CLI 执行（ADR-0011：迁移只在 packages/db 内），
// admin 只负责定位 CLI、注入当前 env、把子进程输出转成可展示的日志。执行是幂等的
// （`migrate deploy` / `db push`），进程内单例去重，失败后可重试。
// 连不上库 / 库不存在时直接失败，不尝试建库。
//
// 两条触发路径共用同一份任务：
//   1. instrumentation（进程启动，fire-and-forget，不阻塞启动）；
//   2. /setup 页面的 POST /api/setup/database（SSE，回放日志）。
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { currentProvider, getDb, resetDb, type DBProvider } from "@openvod/db";

export type DatabaseProbeKind = "ready" | "missing_tables" | "missing_database" | "unreachable";

export interface DatabaseProbe {
  ready: boolean;
  kind: DatabaseProbeKind;
  /** 失败原因（已截断，不含连接串凭据） */
  message: string;
}

export interface BootstrapResult {
  ok: boolean;
  state: "already_ready" | "initialized" | "missing_database" | "unreachable" | "failed";
  message: string;
}

const MAX_LOG_LINES = 2000;
const MIGRATION_TIMEOUT_MS = 180_000;
const PROBE_TIMEOUT_MS = 8_000;

const logLines: string[] = [];
const listeners = new Set<(line: string) => void>();

let inflight: Promise<BootstrapResult> | null = null;
let cached: BootstrapResult | null = null;

/** 日志脱敏：迁移输出不应出现凭据，兜底防止连接串被原样贴到页面上 */
export function scrubSecrets(line: string): string {
  return line
    .replace(/([a-z][a-z0-9+.\-]*:\/\/)([^/\s@]+)@/gi, "$1***@")
    .replace(/\b(MASTER_KEYS|DATABASE_URL|S3_SECRET_ACCESS_KEY|BETTER_AUTH_SECRET)\s*[=:]\s*\S+/gi, "$1=***");
}

/** 把驱动 / Prisma 抛出的错误归类：只有「缺表」能靠初始化解决 */
export function classifyDatabaseError(e: unknown): DatabaseProbe {
  const code = String((e as { code?: unknown })?.code ?? "");
  const raw = e instanceof Error ? e.message : String(e);
  const text = `${code ? `${code}: ` : ""}${raw}`.replace(/\s+/g, " ").slice(0, 400);

  const has = (...markers: string[]) => markers.some((m) => text.toLowerCase().includes(m.toLowerCase()));

  if (
    has("P1003", "unknown database", "er_bad_db_error", "1049") ||
    /database\s+\S+\s+(does not|doesn't)\s+exist/i.test(text)
  ) {
    return { ready: false, kind: "missing_database", message: text };
  }
  if (
    has("P2021", "P2022", "1146", "1054", "no such table", "no such column", "unknown table", "unknown column") ||
    /(table|column)\b.{0,160}?(does not|doesn't)\s+exist/i.test(text)
  ) {
    return { ready: false, kind: "missing_tables", message: text };
  }
  return { ready: false, kind: "unreachable", message: text };
}

/**
 * 丢弃被卡住的连接池：首次连接失败后 MariaDB 池可能一直复用坏连接，
 * 之后即使库恢复也会每次 8s 超时。先清 Prisma 单例，让下一次调用建新池，
 * 旧实例的后台断开不阻塞探测。
 */
function dropBrokenPool(): void {
  try {
    const db = getDb<{ $disconnect?: () => Promise<void> }>();
    resetDb();
    const closing = db.$disconnect?.();
    if (closing) void closing.catch(() => undefined);
  } catch {
    // 单例尚未建立（如 DATABASE_URL 缺失），无需处理
    resetDb();
  }
}

/** 探测数据表是否已建好（只读、轻量）。连接失败时 8s 内返回，避免向导停在空白页。 */
export async function probeDatabase(): Promise<DatabaseProbe> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const db = getDb<{ $queryRaw: (q: TemplateStringsArray) => Promise<unknown[]> }>();
    await Promise.race([
      db.$queryRaw`SELECT 1 FROM system_settings LIMIT 1`,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("连接数据库超时（8s 内未建立连接，检查 DATABASE_URL 与网络可达性）")),
          PROBE_TIMEOUT_MS,
        );
      }),
    ]);
    return { ready: true, kind: "ready", message: "" };
  } catch (e) {
    if (e instanceof Error && /DATABASE_URL 未配置/.test(e.message)) {
      return { ready: false, kind: "unreachable", message: "DATABASE_URL 未配置" };
    }
    const result = classifyDatabaseError(e);
    // 连接层失败（含超时、认证失败）：下一个请求换新池，否则「重试」会一直撞旧池
    if (result.kind === "unreachable") dropBrokenPool();
    return result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function bootstrapLogSnapshot(): string[] {
  return logLines.slice();
}

/** 订阅后续日志行，返回取消函数（用于 SSE） */
export function subscribeBootstrapLog(fn: (line: string) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function pushLine(line: string): void {
  const clean = scrubSecrets(line.replace(/\r$/, ""));
  if (!clean.trim()) return;
  logLines.push(clean);
  if (logLines.length > MAX_LOG_LINES) logLines.splice(0, logLines.length - MAX_LOG_LINES);
  for (const fn of listeners) {
    try {
      fn(clean);
    } catch {
      // 单个订阅者异常不影响迁移本身
    }
  }
}

/** 从 CWD 向上定位 packages/db（与 @openvod/db 的 sqlite 路径解析同一基准） */
function findDbPackageDir(): string | null {
  let dir = process.cwd();
  for (;;) {
    const candidate = join(dir, "packages", "db");
    if (existsSync(join(candidate, "prisma.config.ts"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function resolvePrismaCli(dbDir: string): string | null {
  const candidates = [
    join(dbDir, "node_modules", "prisma", "build", "index.js"),
    join(dbDir, "..", "..", "prisma-cli", "node_modules", "prisma", "build", "index.js"),
    join(dbDir, "..", "..", "node_modules", "prisma", "build", "index.js"),
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function runPrisma(dbDir: string, provider: DBProvider): Promise<{ code: number | null; spawnError: string | null }> {
  const cli = resolvePrismaCli(dbDir);
  if (!cli) {
    return Promise.resolve({ code: null, spawnError: `未找到 Prisma CLI（应在 ${dbDir}/node_modules/prisma）` });
  }
  const args =
    provider === "sqlite"
      ? [cli, "db", "push", "--schema", "prisma/sqlite/schema.sqlite.prisma"]
      : [cli, "migrate", "deploy", "--schema", "prisma/mysql/schema.mysql.prisma"];

  pushLine(provider === "sqlite" ? "$ prisma db push (sqlite)" : "$ prisma migrate deploy (mysql)");

  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, {
      cwd: dbDir,
      env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", CI: "1", PRISMA_HIDE_UPDATE_MESSAGE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const feed = (stream: NodeJS.ReadableStream) => {
      createInterface({ input: stream }).on("line", (line) => pushLine(line));
    };
    if (child.stdout) feed(child.stdout);
    if (child.stderr) feed(child.stderr);

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      pushLine(`初始化超时（${Math.round(MIGRATION_TIMEOUT_MS / 1000)}s），已终止子进程。`);
      child.kill("SIGKILL");
    }, MIGRATION_TIMEOUT_MS);

    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: null, spawnError: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: timedOut ? null : code, spawnError: timedOut ? "初始化超时" : null });
    });
  });
}

async function runBootstrap(): Promise<BootstrapResult> {
  pushLine("检查数据库连接与表结构…");
  const probe = await probeDatabase();
  if (probe.kind === "missing_database" || probe.kind === "unreachable") {
    pushLine(probe.kind === "missing_database" ? `目标数据库不存在：${probe.message}` : `无法连接数据库：${probe.message}`);
    return {
      ok: false,
      state: probe.kind === "missing_database" ? "missing_database" : "unreachable",
      message: probe.message,
    };
  }

  const dbDir = findDbPackageDir();
  if (!dbDir) {
    const message = "未找到 packages/db（迁移目录缺失），本进程无法初始化数据库";
    pushLine(message);
    return { ok: false, state: "failed", message };
  }

  let provider: DBProvider;
  try {
    provider = currentProvider();
  } catch (e) {
    const message = (e as Error).message;
    pushLine(message);
    return { ok: false, state: "failed", message };
  }

  // 表已存在也跑一次：迁移是幂等的，顺带把镜像升级带来的新迁移应用掉
  pushLine(probe.ready ? "数据表已存在，检查待应用的迁移…" : `检测到空库（缺少数据表），开始初始化（${provider}）…`);
  const run = await runPrisma(dbDir, provider);
  if (run.spawnError) pushLine(run.spawnError);

  const after = await probeDatabase();
  if (after.ready) {
    pushLine(probe.ready ? "数据库已就绪，没有待应用的迁移。" : "初始化完成，数据表已就绪。");
    return {
      ok: true,
      state: probe.ready ? "already_ready" : "initialized",
      message: probe.ready ? "数据库已就绪" : "数据库初始化完成",
    };
  }

  const message = run.spawnError ?? (run.code === 0 ? after.message : `迁移命令以退出码 ${run.code ?? "未知"} 结束`);
  pushLine(`数据库未就绪：${message}`);
  return { ok: false, state: "failed", message };
}

function startBootstrap(): Promise<BootstrapResult> {
  if (inflight) return inflight;
  const task = runBootstrap()
    .catch((e) => {
      const message = e instanceof Error ? e.message : "初始化过程异常";
      pushLine(`初始化过程异常：${message}`);
      return { ok: false, state: "failed", message } satisfies BootstrapResult;
    })
    .then((result) => {
      if (result.ok) cached = result;
      return result;
    });

  inflight = task.finally(() => {
    inflight = null;
  });
  return inflight;
}

/**
 * 确保数据表可用。并发调用共享同一个任务；成功结果缓存，但复用前先探测一次——
 * 库被清空 / 表被删后不能拿旧结果糊弄向导。失败不缓存，允许重试。
 */
export async function ensureDatabaseReady(): Promise<BootstrapResult> {
  if (inflight) return inflight;
  if (cached) {
    const probe = await probeDatabase();
    if (probe.ready) return cached;
    cached = null;
  }
  return startBootstrap();
}
