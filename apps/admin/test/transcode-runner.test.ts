// admin 本地转码开关解析（ADR-0029）：未知值必须回落 worker，避免任务留在没人认领的进程里。
import { expect, test } from "bun:test";
import { parseTranscodeExecutor } from "../src/lib/transcode-runner";

test("parseTranscodeExecutor 只认 admin，其余回落 worker", () => {
  expect(parseTranscodeExecutor("admin")).toBe("admin");
  expect(parseTranscodeExecutor(" ADMIN ")).toBe("admin");
  expect(parseTranscodeExecutor("worker")).toBe("worker");
  expect(parseTranscodeExecutor("both")).toBe("worker");
  expect(parseTranscodeExecutor(undefined)).toBe("worker");
});
