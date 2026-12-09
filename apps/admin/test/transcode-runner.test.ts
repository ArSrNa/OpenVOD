// admin 本地转码开关解析（ADR-0029）：未知值必须回落 worker，避免任务留在没人认领的进程里。
import { expect, test } from "bun:test";
import { parseTranscodeExecutor, syncAdminTranscodeRunner } from "../src/lib/transcode-runner";

test("parseTranscodeExecutor 只认 admin，其余回落 worker", () => {
  expect(parseTranscodeExecutor("admin")).toBe("admin");
  expect(parseTranscodeExecutor(" ADMIN ")).toBe("admin");
  expect(parseTranscodeExecutor("worker")).toBe("worker");
  expect(parseTranscodeExecutor("both")).toBe("worker");
  expect(parseTranscodeExecutor(undefined)).toBe("worker");
});

test("运行时切到 admin 立刻启动本地执行器，切回 worker 立刻停", async () => {
  const calls: string[] = [];
  const deps = (executor: string | Promise<string>) => ({
    readExecutor: () => (typeof executor === "string" ? Promise.resolve(executor) : executor),
    start: async () => { calls.push("start"); },
    stop: () => { calls.push("stop"); },
  });

  await syncAdminTranscodeRunner(deps("admin"));
  expect(calls).toEqual(["start"]);

  await syncAdminTranscodeRunner(deps("worker"));
  expect(calls).toEqual(["start", "stop"]);

  // 读开关失败按 worker 处理，不能误把执行器留在 admin 模式。
  await syncAdminTranscodeRunner(deps(Promise.reject(new Error("db down"))));
  expect(calls).toEqual(["start", "stop", "stop"]);
});
