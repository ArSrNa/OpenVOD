import { expect, test } from "bun:test";
import { SETTINGS_GROUPS, type SettingsGroup } from "../src/lib/settings-fields";

const GROUPS = Object.keys(SETTINGS_GROUPS) as SettingsGroup[];

test("每个设置组的 sections 恰好覆盖全部字段一次，且引用有效", () => {
  for (const group of GROUPS) {
    const def = SETTINGS_GROUPS[group];
    const fieldKeys = def.fields.map((f) => f.key);
    const sectionKeys = def.sections.flatMap((s) => s.fields);
    expect(sectionKeys.length).toBe(new Set(sectionKeys).size);
    expect([...sectionKeys].sort()).toEqual([...fieldKeys].sort());
    for (const key of fieldKeys) {
      expect(def.fields.find((f) => f.key === key)?.type).toBeTruthy();
    }
  }
});

test("分发设置按签名方式与鉴权方式收起无关字段", () => {
  const def = SETTINGS_GROUPS.delivery;
  const cdnSection = def.sections.find((s) => s.key === "cdn-auth")!;
  const customSection = def.sections.find((s) => s.key === "custom-signer")!;
  expect(cdnSection.visibleWhen?.({ storage_sign_mode: "s3_presign" })).toBe(false);
  expect(cdnSection.visibleWhen?.({ storage_sign_mode: "cdn_url_auth" })).toBe(true);
  expect(customSection.visibleWhen?.({ storage_sign_mode: "s3_presign" })).toBe(false);
  expect(customSection.visibleWhen?.({ storage_sign_mode: "custom" })).toBe(true);

  const param = def.fields.find((f) => f.key === "storage_cdn_auth_param")!;
  const tokenParam = def.fields.find((f) => f.key === "storage_cdn_auth_token_param")!;
  expect(param.visibleWhen?.({ storage_cdn_auth_type: "a" })).toBe(true);
  expect(param.visibleWhen?.({ storage_cdn_auth_type: "d" })).toBe(false);
  expect(tokenParam.visibleWhen?.({ storage_cdn_auth_type: "a" })).toBe(false);
  expect(tokenParam.visibleWhen?.({ storage_cdn_auth_type: "d" })).toBe(true);
});

test("任务设置仅 HTTP 唤醒模式显示唤醒地址与密钥", () => {
  const notify = SETTINGS_GROUPS.worker.sections.find((s) => s.key === "notify")!;
  expect(notify.visibleWhen?.({ transcode_mode: "http" })).toBe(true);
  expect(notify.visibleWhen?.({ transcode_mode: "resident" })).toBe(false);
  expect(notify.visibleWhen?.({ transcode_mode: "local" })).toBe(false);
});
