// 静态 AI 提示词（ADR-0027 §6，复用 ADR-0019 的模式）：只含字段名与示例值，
// 不含真实 webhook URL / token；一键复制，不调用模型。
import {
  buildMockPayload,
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
  const labels = events.map((event) => `${HOOK_EVENT_META[event].label}（${event}）`).join("、");
  const variables = variableKeysOf(events);
  const example = buildMockPayload(events[0]);
  const eventLines = events
    .map(
      (event) =>
        `- ${HOOK_EVENT_META[event].label}（${event}）：${HOOK_EVENT_META[event].description}` +
        `，在 ${HOOK_EVENT_META[event].process} 进程执行`,
    )
    .join("\n");
  const variableLines = variables
    .map((key) => {
      const def = HOOK_VARIABLE_DEFS[key];
      const owners = events.filter((event) => HOOK_EVENT_META[event].variables.includes(key));
      const scope = owners.length === events.length ? "全部事件" : `仅 ${owners.map((e) => HOOK_EVENT_META[e].label).join("、")}`;
      return `| \`${def.env}\` | ${def.label} | ${def.description}（${scope}） | ${def.example} |`;
    })
    .join("\n");

  return `你是一个 OpenVOD 生命周期 Hook 脚本助手。请生成一个 bash 脚本，在事件发生时把完整 payload 推送到我的 webhook。

## 订阅的事件
${eventLines}

## 变量
环境变量始终存在；字段缺失时值为空字符串，可以直接配合 \`set -u\` 使用。stdin 也是同一份 JSON。

| 变量 | 含义 | 说明 | 示例 |
|---|---|---|---|
${variableLines}

## payload 示例
\`\`\`json
${JSON.stringify(example, null, 2)}
\`\`\`

## 脚本要求
- 用 \`#!/usr/bin/env bash\` + \`set -euo pipefail\`。
- 取值一律写 \`"\${OPENVOD_XXX}"\`（加引号）；先用 \`[ -n "\${OPENVOD_MEDIA_ID:-}" ]\` 判空再发请求。
- 用 \`curl --fail --silent --show-error\`，\`Content-Type: application/json\`，body 用 \`"\${OPENVOD_PAYLOAD}"\`。
- 不要硬编码密钥；token 由我自行替换为占位符。
- 退出码 0 表示成功，非 0 会被记录为失败；超时默认 10 秒（上限 60 秒）。
- 消费方用 \`OPENVOD_EVENT_ID\` 去重；只有 \`media.upload.completed\` / \`transcode.completed\` 提供稳定的 \`OPENVOD_DEDUPE_KEY\`。

## 脚本骨架
\`\`\`bash
#!/usr/bin/env bash
set -euo pipefail

curl --fail --silent --show-error \\
  -H 'Content-Type: application/json' \\
  --data "\${OPENVOD_PAYLOAD}" \\
  "https://example.com/openvod/hook"
\`\`\`

当前选择：${labels}。${input.notes?.trim() ? `\n补充要求：${input.notes.trim()}` : ""}`;
}
