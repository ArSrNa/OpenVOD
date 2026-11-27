import { expect, test } from "bun:test";

import {
  DEFAULT_PLAYBACK_USERNAME,
  ensureDefaultPlaybackUser,
  ensureJwtSigningKey,
  type FirstRunDeps,
} from "../src/lib/first-run-playback";

function fakeDeps(opts: {
  existingKey?: Record<string, unknown>;
  userCount?: number;
  preview?: { username: string; password: string };
} = {}) {
  const state = {
    users: [] as Array<Record<string, unknown>>,
    keys: [] as Array<Record<string, any>>,
    preview: opts.preview ?? { username: "", password: "" },
    previewWrites: [] as Array<{ username: string; password: string }>,
  };
  if (opts.existingKey) state.keys.push({ state: "ACTIVE", ...opts.existingKey });
  const deps: FirstRunDeps = {
    db: () => ({
      user: {
        count: async () => opts.userCount ?? state.users.length,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          state.users.push(data);
          return { id: "u1", ...data };
        },
      },
      signingKey: {
        findFirst: async () => state.keys.find((k) => k.state === "ACTIVE") ?? null,
        update: async ({ where, data }: { where: { kid: string }; data: Record<string, unknown> }) => {
          const key = state.keys.find((k) => k.kid === where.kid);
          if (key) Object.assign(key, data);
        },
        create: async ({ data }: { data: Record<string, unknown> }) => {
          state.keys.push(data);
        },
      },
    }),
    random: (bytes) => Buffer.alloc(bytes, 7),
    hashPassword: async (password) => `hash:${password}`,
    wrapPrivateKey: (plain) => `wrapped:${plain.toString("hex")}`,
    readPreviewAccount: async () => state.preview,
    writePreviewAccount: async (username, password) => {
      state.previewWrites.push({ username, password });
      state.preview = { username, password };
    },
  };
  return { deps, state };
}

test("空库创建默认播放账号，口令哈希入库并自动配好预览", async () => {
  const { deps, state } = fakeDeps();
  const account = await ensureDefaultPlaybackUser(deps);
  const password = Buffer.alloc(24, 7).toString("base64url");

  expect(account).toEqual({ username: DEFAULT_PLAYBACK_USERNAME, password });
  expect(state.users).toHaveLength(1);
  expect(state.users[0]).toMatchObject({
    username: "preview",
    passwordHash: `hash:${password}`,
    status: "ACTIVE",
    distributionPolicy: null,
  });
  expect(state.previewWrites).toEqual([{ username: "preview", password }]);
});

test("已有用户或预览配置时不覆盖", async () => {
  const existing = fakeDeps({ userCount: 1 });
  expect(await ensureDefaultPlaybackUser(existing.deps)).toBeNull();
  expect(existing.state.users).toHaveLength(0);
  expect(existing.state.previewWrites).toHaveLength(0);

  const configured = fakeDeps({ preview: { username: "custom", password: "secret" } });
  expect(await ensureDefaultPlaybackUser(configured.deps)).not.toBeNull();
  expect(configured.state.previewWrites).toHaveLength(0);
});

test("JWT 密钥幂等，轮换时旧密钥转 RETIRING", async () => {
  const { deps, state } = fakeDeps();

  const first = await ensureJwtSigningKey(deps);
  expect(first.created).toBe(true);
  expect(state.keys).toHaveLength(1);
  expect(state.keys[0]).toMatchObject({ kind: "JWT", state: "ACTIVE", alg: "ES256" });
  expect(state.keys[0].privateEnc).toMatch(/^wrapped:[0-9a-f]{64}$/);
  expect(JSON.parse(state.keys[0].publicJwk)).not.toHaveProperty("d");

  expect((await ensureJwtSigningKey(deps)).created).toBe(false);
  expect(state.keys).toHaveLength(1);

  const rotated = await ensureJwtSigningKey(deps, true);
  expect(rotated.retiredKid).toBe(first.kid);
  expect(state.keys).toHaveLength(2);
  expect(state.keys.find((k) => k.kid === first.kid)?.state).toBe("RETIRING");
});
