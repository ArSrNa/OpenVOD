import { describe, expect, test } from "bun:test";
import { classifyDatabaseError, scrubSecrets } from "../src/lib/database-bootstrap";

describe("classifyDatabaseError", () => {
  test("缺表算可初始化", () => {
    const p2021 = Object.assign(new Error("The table `openvod.system_settings` does not exist in the current database."), {
      code: "P2021",
    });
    expect(classifyDatabaseError(p2021).kind).toBe("missing_tables");

    expect(classifyDatabaseError(new Error("Table 'openvod.system_settings' doesn't exist")).kind).toBe("missing_tables");
    expect(classifyDatabaseError(new Error("SQLITE_ERROR: no such table: system_settings")).kind).toBe("missing_tables");
  });

  test("库不存在与缺表区分开", () => {
    expect(classifyDatabaseError(new Error("Unknown database 'openvod'")).kind).toBe("missing_database");
    expect(classifyDatabaseError(Object.assign(new Error("db down"), { code: "P1003" })).kind).toBe("missing_database");
  });

  test("连接类错误不误判为缺表", () => {
    expect(classifyDatabaseError(new Error("connect ECONNREFUSED 127.0.0.1:3306")).kind).toBe("unreachable");
    expect(classifyDatabaseError(new Error("Access denied for user 'openvod'")).kind).toBe("unreachable");
    expect(classifyDatabaseError(new Error("连接数据库超时（8s 内未建立连接）")).kind).toBe("unreachable");
  });

  test("错误信息截断且保留错误码", () => {
    const long = Object.assign(new Error("x".repeat(1000)), { code: "P2021" });
    const r = classifyDatabaseError(long);
    expect(r.message.startsWith("P2021: ")).toBe(true);
    expect(r.message.length).toBeLessThanOrEqual(400);
  });
});

describe("scrubSecrets", () => {
  test("连接串凭据脱敏", () => {
    expect(scrubSecrets("Datasource at mysql://openvod:secret@db.internal:3306/openvod")).toBe(
      "Datasource at mysql://***@db.internal:3306/openvod",
    );
  });

  test("环境变量赋值脱敏", () => {
    expect(scrubSecrets("DATABASE_URL=mysql://root:pw@127.0.0.1/db")).toBe("DATABASE_URL=***");
    expect(scrubSecrets("MASTER_KEYS=v1:abcdef")).toBe("MASTER_KEYS=***");
  });

  test("普通日志保持原样", () => {
    const line = "Applying migration `20260918000000_init`";
    expect(scrubSecrets(line)).toBe(line);
  });
});
