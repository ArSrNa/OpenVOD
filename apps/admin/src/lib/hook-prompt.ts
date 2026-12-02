// 静态 AI 提示词（ADR-0027 §6）：只给事件、变量和脚本骨架，
// 按运行时输出 Bash 或 Node.js（Bun）；不绑定 webhook，不含真实地址或密钥。
import {
  HOOK_EVENT_META,
  HOOK_VARIABLE_DEFS,
  isHookEventName,
  type HookEventName,
  type HookVariableKey,
} from "@openvod/hooks/events";
import type { HookRuntime } from "@openvod/shared";

export interface HookPromptInput {
  events: readonly string[];
  runtime?: HookRuntime;
  notes?: string;
}

function variableKeysOf(events: HookEventName[]): HookVariableKey[] {
  const keys: HookVariableKey[] = [];
  for (const event of events) {
    for (const key of HOOK_EVENT_META[event].variables) {
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

/** 生成可直接粘贴给 AI 的脚本提示词；事件为空时抛错（调用方应先校验） */
export function buildHookPrompt(input: HookPromptInput): string {
  const events = input.events.filter(isHookEventName);
  if (!events.length) throw new Error("至少选择一个触发类型");
  const eventLines = events
    .map((event) => `- ${HOOK_EVENT_META[event].label}（${event}）`)
    .join("\n");
  const variableLines = variableKeysOf(events)
    .map((key) => {
      const def = HOOK_VARIABLE_DEFS[key];
      return `- \`${def.env}\`：${def.label}，例：${def.example}`;
    })
    .join("\n");

  const runtime: HookRuntime = input.runtime === "BUN" ? "BUN" : "BASH";
  const intro =
    runtime === "BUN"
      ? "请用 Node.js（Bun 运行时）写一个 OpenVOD 事件 Hook 脚本。"
      : "请用 bash 写一个 OpenVOD 事件 Hook 脚本。";
  const variableNote =
    runtime === "BUN"
      ? "字段缺失时为空字符串，可以直接读取 `process.env.OPENVOD_*`；stdin 也是同一份 JSON。"
      : "字段缺失时为空字符串，可以直接配合 `set -u` 使用；stdin 也是同一份 JSON。";
  const skeleton =
    runtime === "BUN"
      ? `\`\`\`js
const payload = JSON.parse((await Bun.stdin.text()) || "{}");

// 变量在 process.env 里；字段缺失时为空字符串
const mediaId = process.env.OPENVOD_MEDIA_ID;

// 在这里执行你的任务，例如调用 Python：
// Bun.spawnSync(["python3", "/path/to/your-script.py", mediaId]);
\`\`\``
      : `\`\`\`bash
#!/usr/bin/env bash
set -euo pipefail

# 在这里执行你的任务，例如调用 Python：
# python3 /path/to/your-script.py "$OPENVOD_MEDIA_ID"
\`\`\``;
  const requirements =
    runtime === "BUN"
      ? `- 变量从 \`process.env.OPENVOD_*\` 读取。
- 未捕获异常或非 0 退出码记为失败。
- 超时默认 10 秒，可在事件设置里调整，最大 60 秒。`
      : `- 变量加引号，如 \`"$OPENVOD_MEDIA_ID"\`。
- 退出码 0 表示成功，非 0 记为失败。
- 超时默认 10 秒，可在事件设置里调整，最大 60 秒。`;

  return `${intro}

## 事件
${eventLines}

## 可用变量
${variableNote}

${variableLines}

## 脚本骨架
${skeleton}

## 要求
${requirements}${input.notes?.trim() ? `\n\n补充要求：${input.notes.trim()}` : ""}`;
}
