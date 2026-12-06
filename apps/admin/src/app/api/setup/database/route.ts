// POST /api/setup/database：首次启动建表（ADR-0028）。
//
// 以 SSE 返回初始化日志（`data: {"type":"log"|"done",...}`），供 /setup 页面在
// 「正在初始化数据库」阶段边跑边展示。执行体与进程启动时的自动初始化共用同一任务，
// 重复调用不会并发跑迁移；失败后可再次 POST 重试。
import { apiError } from "@/lib/api";
import { isSetupCompleted } from "@/lib/settings";
import { bootstrapLogSnapshot, ensureDatabaseReady, subscribeBootstrapLog } from "@/lib/database-bootstrap";

export const dynamic = "force-dynamic";

export async function POST(): Promise<Response> {
  // 已完成初始化后不再暴露建表入口（向导路由本身也只在未完成时可达）
  if (await isSetupCompleted().catch(() => false)) {
    return apiError("forbidden", "系统已完成初始化", 403);
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (event: unknown): void => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          closed = true;
        }
      };

      // 先回放已有日志，再订阅增量（同步执行，中间不会插入新的日志行）
      for (const line of bootstrapLogSnapshot()) send({ type: "log", line });
      const unsubscribe = subscribeBootstrapLog((line) => send({ type: "log", line }));

      ensureDatabaseReady()
        .then((result) => send({ type: "done", ...result }))
        .catch(() => send({ type: "done", ok: false, state: "failed", message: "初始化过程异常" }))
        .finally(() => {
          unsubscribe();
          closed = true;
          try {
            controller.close();
          } catch {
            // 客户端已断开
          }
        });
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
