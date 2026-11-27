// 首次启动自动准备播放链路（ADR-0006 / ADR-0007 / ADR-0015）：
//   1) 生成 ES256 JWT 签名密钥（缺 ACTIVE 行时才生成）；
//   2) 空库时创建一个默认播放账号，口令随机生成；
//   3) 未配置预览账号时，把该账号写入系统设置供管理端预览使用。
// 只在 /api/setup 完成时调用；已有密钥 / 用户 / 预览配置一律不覆盖。
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { parseMasterKeys, pickWrappingMasterKey, wrap } from "@openvod/crypto";
import { getDb } from "@openvod/db";

import { hashPassword } from "./password";
import { getSettingsSnapshot, writeSettings } from "./settings";

export const DEFAULT_PLAYBACK_USERNAME = "preview";
const PASSWORD_BYTES = 24;

export interface FirstRunDeps {
  db(): any;
  /** 随机字节：口令与 kid 都从这里取，测试可注入固定值 */
  random(bytes: number): Buffer;
  hashPassword(password: string): Promise<string>;
  /** MK 封装私钥标量（hex(iv||ct||tag)，与 bootstrap-playback 一致） */
  wrapPrivateKey(plain: Buffer): string;
  readPreviewAccount(): Promise<{ username: string; password: string }>;
  writePreviewAccount(username: string, password: string): Promise<void>;
}

export const defaultFirstRunDeps: FirstRunDeps = {
  db: () => getDb<any>(),
  random: (bytes) => randomBytes(bytes),
  hashPassword,
  wrapPrivateKey: (plain) => {
    const mks = parseMasterKeys(process.env.MASTER_KEYS);
    return wrap(pickWrappingMasterKey(mks).key, plain).toString("hex");
  },
  readPreviewAccount: async () => {
    const snap = await getSettingsSnapshot();
    return { username: snap.admin.previewUsername, password: snap.admin.previewPassword };
  },
  writePreviewAccount: async (username, password) => {
    await writeSettings({
      delivery_preview_username: username,
      delivery_preview_password: password,
    });
  },
};

export interface JwtKeyResult {
  kid: string;
  created: boolean;
  retiredKid?: string;
}

/** 缺 ACTIVE 密钥时生成；rotate=true 时新增一把并把旧的置 RETIRING（双 kid 宽限） */
export async function ensureJwtSigningKey(
  deps: FirstRunDeps = defaultFirstRunDeps,
  rotate = false,
): Promise<JwtKeyResult> {
  const db = deps.db();
  const existing = await db.signingKey.findFirst({ where: { kind: "JWT", state: "ACTIVE" } });
  if (existing && !rotate) return { kid: existing.kid, created: false };

  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const publicJwk = publicKey.export({ format: "jwk" });
  // private_enc 是 VARCHAR(191)：存 32B P-256 标量而不是 PKCS#8 DER（分发端 ParsePrivateKey 两种都认）
  const scalar = Buffer.from((privateKey.export({ format: "jwk" }) as { d: string }).d, "base64url");
  if (scalar.length !== 32) throw new Error(`JWT 私钥标量长度异常：${scalar.length}（应为 32B）`);
  const kid = `jwt_${deps.random(8).toString("hex")}`;

  if (existing) {
    await db.signingKey.update({ where: { kid: existing.kid }, data: { state: "RETIRING" } });
  }
  await db.signingKey.create({
    data: {
      kid,
      kind: "JWT",
      state: "ACTIVE",
      alg: "ES256",
      publicJwk: JSON.stringify(publicJwk),
      privateEnc: deps.wrapPrivateKey(scalar),
    },
  });
  return { kid, created: true, ...(existing ? { retiredKid: existing.kid } : {}) };
}

export interface DefaultPlaybackAccount {
  username: string;
  password: string;
}

/** 空库时创建默认播放账号并自动配好管理端预览；已有用户或预览配置则跳过，绝不覆盖口令 */
export async function ensureDefaultPlaybackUser(
  deps: FirstRunDeps = defaultFirstRunDeps,
): Promise<DefaultPlaybackAccount | null> {
  const db = deps.db();
  if ((await db.user.count()) > 0) return null;

  const password = deps.random(PASSWORD_BYTES).toString("base64url");
  const passwordHash = await deps.hashPassword(password);
  await db.user.create({
    data: {
      username: DEFAULT_PLAYBACK_USERNAME,
      passwordHash,
      displayName: "预览账号",
      status: "ACTIVE",
      maxConcurrentSessions: 0,
      concurrencyMode: "limit",
      distributionPolicy: null,
    },
  });

  const current = await deps.readPreviewAccount();
  if (!current.username || !current.password) {
    await deps.writePreviewAccount(DEFAULT_PLAYBACK_USERNAME, password);
  }
  return { username: DEFAULT_PLAYBACK_USERNAME, password };
}

/** /api/setup 完成后的整体引导：密钥 + 默认账号，返回需一次性展示的凭据 */
export async function bootstrapFirstRunPlayback(
  deps: FirstRunDeps = defaultFirstRunDeps,
): Promise<DefaultPlaybackAccount | null> {
  await ensureJwtSigningKey(deps);
  return ensureDefaultPlaybackUser(deps);
}
