// 播放端用户事件派发（ADR-0027 追加）：用户路由只传快照与事件特有字段。
import { buildUserPayload, type UserEventName } from "@openvod/hooks/events";
import { dispatchHookEvent } from "@openvod/hooks/runner";

export interface UserHookSnapshot {
  id: string;
  username: string;
  display_name?: string | null;
  status?: string;
  max_concurrent_sessions?: number;
  concurrency_mode?: string;
}

export async function dispatchUserHookEvent(
  event: UserEventName,
  user: UserHookSnapshot,
  extra: { changes?: string[]; revokedSessions?: number } = {},
): Promise<void> {
  await dispatchHookEvent(
    event,
    buildUserPayload({
      event,
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      status: user.status,
      maxConcurrentSessions: user.max_concurrent_sessions,
      concurrencyMode: user.concurrency_mode,
      ...extra,
    }),
  );
}
