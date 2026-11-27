// 播放链路引导（开发 / 首次部署；ADR-0006 §3 / ADR-0007）
//   1) 生成 ES256(P-256) JWT 签名密钥：私钥以 MK(AES-256-GCM) 封装写入 signing_keys（kind=JWT, state=ACTIVE）
//      —— 分发端 login 用它签发 JWT；公钥 JWK 一并入库（便于外部验签）
//   2) 创建 / 重置播放端用户（bcrypt，管理端维护 users 表；分发给播放端登录）
// 用法：bun apps/admin/scripts/bootstrap-playback.ts <username> <password≥8位> [显示名] [--rotate-jwt-key]
// 幂等：已有 ACTIVE JWT 密钥时跳过生成（--rotate-jwt-key 则新增一把并把旧的置 RETIRING）。
import { getDb } from "@openvod/db";
import { defaultFirstRunDeps, ensureJwtSigningKey } from "../src/lib/first-run-playback";
import { hashPassword, PASSWORD_MAX_LENGTH } from "../src/lib/password";

const args = process.argv.slice(2);
const rotate = args.includes("--rotate-jwt-key");
const [username, password, displayName] = args.filter((a) => !a.startsWith("--"));

if (!username || !password || password.length < 8) {
  console.error(
    "用法：bun apps/admin/scripts/bootstrap-playback.ts <username> <password≥8位> [显示名] [--rotate-jwt-key]",
  );
  process.exit(1);
}
// 与 contracts CreateUserRequest 对齐：bcrypt 只取前 72 字节，超出部分被静默丢弃（截断点还可能
// 落在多字节字符中间，导致校验端对同一口令判定不一致），契约层直接拒绝超长口令。
if (password.length > PASSWORD_MAX_LENGTH) {
  console.error(
    `[bootstrap] 口令过长：${password.length} 字符（上限 ${PASSWORD_MAX_LENGTH}，bcrypt 只取前 72 字节）`,
  );
  process.exit(1);
}

const db = getDb<any>();

// ---- 1) JWT 签名密钥 ----
const key = await ensureJwtSigningKey(defaultFirstRunDeps, rotate);
console.log(
  key.created
    ? `[bootstrap] JWT 签名密钥已入库：kid=${key.kid}` +
        (key.retiredKid ? `；旧 kid=${key.retiredKid} → RETIRING` : "")
    : `[bootstrap] 已有 ACTIVE JWT 密钥（kid=${key.kid}），跳过生成（--rotate-jwt-key 强制新增）`,
);

// ---- 2) 播放端用户 ----
// 哈希走管理端唯一实现 lib/password.ts（cost 12，ADR-0007）：与「管理端重置密码」同一路径，
// 避免两处 bcrypt 参数漂移导致同库口令一套能登一套不能登。
const passwordHash = await hashPassword(password);
const user = await db.user.findUnique({ where: { username } });
if (user) {
  await db.user.update({ where: { username }, data: { passwordHash, status: "ACTIVE" } });
  console.log(`[bootstrap] 已重置播放端用户：${username}（id=${user.id}）`);
} else {
  const created = await db.user.create({
    data: { username, passwordHash, displayName: displayName ?? null, status: "ACTIVE" },
  });
  console.log(`[bootstrap] 已创建播放端用户：${username}（id=${created.id}）`);
}

console.log(
  "[bootstrap] 下一步：重启 delivery 后 login →\n" +
    `  curl -sX POST http://127.0.0.1:9000/v1/auth/login -H 'content-type: application/json' \\\n` +
    `    -d '{"username":"${username}","password":"<密码>"}'`,
);
process.exit(0);
