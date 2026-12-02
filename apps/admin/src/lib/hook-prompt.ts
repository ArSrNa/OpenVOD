// 静态 AI 提示词（ADR-0027 §6）：只给事件、变量和 bash 骨架，
// 不绑定 webhook 之类的具体消费方式；不含真实地址或密钥。
import {
  HOOK_EVENT_META,
  HOOK_VARIABLE_DEFS,
  isHookEventName,
  type HookEventName,
  type HookVariableKey,
} from "@openvod/hooks/events";

export interface HookPromptInput {
  events: readonly string[];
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

  return `请用 bash 写一个 OpenVOD 事件 Hook 脚本。

## 事件
${eventLines}

## 可用变量
字段缺失时为空字符串，可以直接配合 \`set -u\` 使用；stdin 也是同一份 JSON。

${variableLines}

## 脚本骨架
\`\`\`bash
#!/usr/bin/env bash
set -euo pipefail

# 在这里执行你的任务，例如调用 Python：
# python3 /path/to/your-script.py "$OPENVOD_MEDIA_ID"
\`\`\`

## 要求
- 变量加引号，如 \`"$OPENVOD_MEDIA_ID"\`。
- 退出码 0 表示成功，非 0 记为失败。
- 超时默认 10 秒，可在事件设置里调整，最大 60 秒。${input.notes?.trim() ? `\n\n补充要求：${input.notes.trim()}` : ""}`;
}
