import { describe, expect, it } from "vitest";
import { requireAdmin } from "../apps/gateway/src/auth/admin";

const SESSION_TOKEN = "session-token-for-tests";
const CSRF_TOKEN = "csrf-token-for-tests";

const sessionRow = {
  id: "s1",
  admin_id: "a1",
  token_hash: "irrelevant",
  csrf_token: CSRF_TOKEN,
  created_at: new Date().toISOString(),
  expires_at: new Date(Date.now() + 60_000).toISOString(),
  revoked_at: null,
  ip: null,
  user_agent: null,
};

const adminRow = { id: "a1", email: "admin@example.com", password_hash: "x", created_at: sessionRow.created_at };

function fakeDb() {
  return {
    prepare(sql: string) {
      const row = sql.includes("FROM admin_sessions") ? sessionRow : adminRow;
      return { bind: () => ({ first: async () => row, run: async () => ({}) }) };
    },
  };
}

const env = { DB: fakeDb() } as never;

function request(method: string, headers: Record<string, string>) {
  return new Request("https://example.com/admin/api/api-keys", { method, headers });
}

const sessionCookie = `gr_admin_session=${SESSION_TOKEN}; gr_csrf=${CSRF_TOKEN}`;

describe("admin CSRF guard", () => {
  it("lets a mutation through when the header matches the session token", async () => {
    const ctx = await requireAdmin(env, request("POST", { cookie: sessionCookie, "x-glitchroute-csrf": CSRF_TOKEN }));
    expect(ctx.email).toBe("admin@example.com");
  });

  it("refuses a mutation that only carries the CSRF cookie", async () => {
    await expect(requireAdmin(env, request("POST", { cookie: sessionCookie }))).rejects.toThrow(
      /CSRF/,
    );
  });

  it("refuses a mutation with a wrong header token", async () => {
    await expect(
      requireAdmin(env, request("POST", { cookie: sessionCookie, "x-glitchroute-csrf": "wrong" })),
    ).rejects.toThrow(/CSRF/);
  });

  it("refuses a cross-site mutation that carries the cookie jar", async () => {
    await expect(
      requireAdmin(
        env,
        request("POST", { cookie: sessionCookie, origin: "https://evil.example", "sec-fetch-site": "cross-site" }),
      ),
    ).rejects.toThrow(/CSRF/);
  });

  it("never asks for a token on reads", async () => {
    const ctx = await requireAdmin(env, request("GET", { cookie: sessionCookie }));
    expect(ctx.adminId).toBe("a1");
  });

  it("rejects an unauthenticated mutation before looking at the token", async () => {
    await expect(
      requireAdmin(env, request("POST", { "x-glitchroute-csrf": CSRF_TOKEN })),
    ).rejects.toThrow(/session/i);
  });
});
