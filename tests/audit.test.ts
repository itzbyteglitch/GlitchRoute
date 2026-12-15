import { describe, expect, it } from "vitest";
import { AUDIT_RETENTION_DAYS, AUDIT_RETENTION_MAX_DAYS, hashPassword } from "@glitchroute/shared";
import { auditRetentionDays, pruneTelemetry } from "@glitchroute/storage";
import { loginAdmin, logoutAdmin } from "../apps/gateway/src/auth/admin";
import type { Env } from "../apps/gateway/src/env";
import { fakeCache, fakeCoordinator, fakeDb } from "./fakes";

const PASSWORD = "correct horse battery";

async function envWithAdmin(log: Array<{ sql: string; args: unknown[] }>): Promise<Env> {
  const db = fakeDb({
    log,
    overrides: [
      {
        match: /FROM admin WHERE email/i,
        rows: [{ id: "admin-1", email: "admin@example.com", password_hash: await hashPassword(PASSWORD, 1000) }],
      },
    ],
  });
  return {
    DB: db,
    CACHE: fakeCache(),
    COORDINATOR: fakeCoordinator().namespace,
    ENCRYPTION_KEY: "test-key",
    ENVIRONMENT: "test",
  } as unknown as Env;
}

const auditRows = (log: Array<{ sql: string; args: unknown[] }>) =>
  log.filter((statement) => /INSERT INTO audit_logs/i.test(statement.sql));

const daysAgo = (iso: unknown) => (Date.now() - Date.parse(String(iso))) / 86_400_000;

describe("audit retention window", () => {
  it("defaults to ten days and refuses to exceed thirty", () => {
    expect(auditRetentionDays(undefined)).toBe(AUDIT_RETENTION_DAYS);
    expect(auditRetentionDays("not-a-number")).toBe(AUDIT_RETENTION_DAYS);
    expect(auditRetentionDays(0)).toBe(AUDIT_RETENTION_DAYS);
    expect(auditRetentionDays(7)).toBe(7);
    expect(auditRetentionDays(365)).toBe(AUDIT_RETENTION_MAX_DAYS);
  });

  it("prunes audit rows at the configured cutoff", async () => {
    const log: Array<{ sql: string; args: unknown[] }> = [];
    await pruneTelemetry(fakeDb({ log }), 30, 14, 12);
    const statement = log.find((entry) => /DELETE FROM audit_logs/i.test(entry.sql));
    expect(statement).toBeDefined();
    expect(daysAgo(statement?.args[0])).toBeCloseTo(12, 1);
  });

  it("clamps an oversized window before deleting", async () => {
    const log: Array<{ sql: string; args: unknown[] }> = [];
    await pruneTelemetry(fakeDb({ log }), 30, 14, 400);
    const statement = log.find((entry) => /DELETE FROM audit_logs/i.test(entry.sql));
    expect(daysAgo(statement?.args[0])).toBeCloseTo(AUDIT_RETENTION_MAX_DAYS, 1);
  });
});

describe("sign-in audit trail", () => {
  it("records a failed sign-in with the attempted email and client IP", async () => {
    const log: Array<{ sql: string; args: unknown[] }> = [];
    const env = await envWithAdmin(log);

    await expect(
      loginAdmin(env, { email: "Admin@Example.com", password: "wrong password", ip: "203.0.113.9", userAgent: "vitest" }),
    ).rejects.toThrow(/Invalid email or password/);

    const rows = auditRows(log);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.args[2]).toBe("admin@example.com");
    expect(rows[0]?.args[3]).toBe("admin.login_failed");
    expect(rows[0]?.args[6]).toBe("203.0.113.9");
    expect(String(rows[0]?.args[5])).toContain("bad_password");
  });

  it("records a successful sign-in and sign-out with the client IP", async () => {
    const log: Array<{ sql: string; args: unknown[] }> = [];
    const env = await envWithAdmin(log);

    await loginAdmin(env, { email: "admin@example.com", password: PASSWORD, ip: "198.51.100.4", userAgent: "vitest" });
    const session = log.find((entry) => /INSERT INTO admin_sessions/i.test(entry.sql));
    expect(session?.args[6]).toBe("198.51.100.4");

    const login = auditRows(log).find((row) => row.args[3] === "admin.login");
    expect(login?.args[2]).toBe("admin@example.com");
    expect(login?.args[6]).toBe("198.51.100.4");

    await logoutAdmin(
      env,
      { adminId: "admin-1", email: "admin@example.com", sessionId: String(session?.args[0]), csrfToken: "csrf" },
      "198.51.100.4",
    );
    const logout = auditRows(log).find((row) => row.args[3] === "admin.logout");
    expect(logout?.args[6]).toBe("198.51.100.4");
  });
});
