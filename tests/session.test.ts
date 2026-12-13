import { beforeEach, describe, expect, it } from "vitest";
import {
  authenticateAdmin,
  changePassword,
  issueSession,
  logoutAdmin,
  revokeEverySession,
} from "../apps/gateway/src/auth/admin";
import { CSRF_COOKIE, SESSION_COOKIE, hashPassword, sha256Hex } from "@glitchroute/shared";
import type { Env } from "../apps/gateway/src/env";
import { fakeCache } from "./fakes";

/**
 * GR-004 regression suite. Administrator sessions are opaque random tokens whose SHA-256 hash lives
 * in D1; validity is decided by that row's expiry and revocation, not by a signing secret. These
 * tests drive the real auth module against an in-memory D1.
 */

type Row = Record<string, unknown>;

interface State {
  admin: Row[];
  sessions: Row[];
}

function makeDb(state: State): Env["DB"] {
  const statement = (sql: string, args: unknown[]) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    async all<T>() {
      return { results: [] as T[], success: true };
    },
    async first<T>() {
      if (/COUNT\(\*\)/i.test(sql)) return { c: state.admin.length } as T;
      if (/FROM admin WHERE id = \?/i.test(sql)) return (state.admin.find((row) => row.id === args[0]) ?? null) as T | null;
      if (/FROM admin_sessions WHERE token_hash = \?/i.test(sql)) {
        return (state.sessions.find((row) => row.token_hash === args[0]) ?? null) as T | null;
      }
      return null;
    },
    async run() {
      if (/INSERT INTO admin_sessions/i.test(sql)) {
        const [id, admin_id, token_hash, csrf_token, created_at, expires_at, ip, user_agent] = args;
        state.sessions.push({
          id,
          admin_id,
          token_hash,
          csrf_token,
          created_at,
          expires_at,
          revoked_at: null,
          ip,
          user_agent,
        });
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE admin_sessions SET revoked_at = \? WHERE id = \?/i.test(sql)) {
        const row = state.sessions.find((entry) => entry.id === args[1]);
        if (row) row.revoked_at = args[0];
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE admin_sessions SET revoked_at = \? WHERE admin_id = \?/i.test(sql)) {
        for (const row of state.sessions) {
          if (row.admin_id === args[1] && row.revoked_at === null) row.revoked_at = args[0];
        }
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE admin SET password_hash = \?/i.test(sql)) {
        const row = state.admin.find((entry) => entry.id === args[2]);
        if (row) row.password_hash = args[0];
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/INSERT INTO audit_logs/i.test(sql)) {
        return { meta: { changes: 1 }, results: [], success: true };
      }
      throw new Error(`unhandled statement: ${sql}`);
    },
  });
  return { prepare: (sql: string) => statement(sql, []) } as unknown as Env["DB"];
}

async function setup() {
  const state: State = {
    admin: [{ id: "admin-1", email: "admin@example.com", password_hash: await hashPassword("correct horse battery", 1000) }],
    sessions: [],
  };
  const env = { DB: makeDb(state), CACHE: fakeCache(), ENCRYPTION_KEY: "k", ENVIRONMENT: "test" } as unknown as Env;
  return { env, state };
}

function cookieRequest(token: string | null, method = "GET"): Request {
  return new Request("https://gateway.test/admin/api/auth/me", {
    method,
    headers: token ? { cookie: `${SESSION_COOKIE}=${token}` } : {},
  });
}

describe("GR-004 session lifecycle", () => {
  let env: Env;
  let state: State;

  beforeEach(async () => {
    ({ env, state } = await setup());
  });

  it("creates a session whose token is stored only as a hash", async () => {
    const result = await issueSession(env, "admin-1", "admin@example.com", "127.0.0.1", "vitest");
    const token = result.cookies[0]?.split(";")[0]?.split("=")[1] as string;
    expect(token).toBeTruthy();
    expect(state.sessions).toHaveLength(1);
    expect(state.sessions[0]?.token_hash).toBe(await sha256Hex(token));
    expect(state.sessions[0]?.token_hash).not.toBe(token);
  });

  it("authenticates a live session", async () => {
    const result = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const token = /gr_admin_session=([^;]+)/.exec(result.cookies[0] as string)?.[1] as string;
    const admin = await authenticateAdmin(env, cookieRequest(token));
    expect(admin).toMatchObject({ adminId: "admin-1", email: "admin@example.com", sessionId: result.sessionId });
  });

  it("rejects a request with no session cookie", async () => {
    expect(await authenticateAdmin(env, cookieRequest(null))).toBeNull();
  });

  it("rejects a forged token", async () => {
    await issueSession(env, "admin-1", "admin@example.com", null, null);
    expect(await authenticateAdmin(env, cookieRequest("not-a-real-token"))).toBeNull();
  });

  it("rejects an expired session", async () => {
    const result = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const row = state.sessions.find((entry) => entry.id === result.sessionId);
    if (row) row.expires_at = new Date(Date.now() - 1000).toISOString();
    const token = /gr_admin_session=([^;]+)/.exec(result.cookies[0] as string)?.[1] as string;
    expect(await authenticateAdmin(env, cookieRequest(token))).toBeNull();
  });

  it("rejects a revoked session", async () => {
    const result = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const token = /gr_admin_session=([^;]+)/.exec(result.cookies[0] as string)?.[1] as string;
    const admin = await authenticateAdmin(env, cookieRequest(token));
    await logoutAdmin(env, admin as NonNullable<typeof admin>);
    expect(await authenticateAdmin(env, cookieRequest(token))).toBeNull();
  });

  it("sets HttpOnly, Secure, SameSite=Strict cookies", async () => {
    const result = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const session = result.cookies[0] as string;
    const csrf = result.cookies[1] as string;
    expect(session).toContain("HttpOnly");
    expect(session).toContain("Secure");
    expect(session).toContain("SameSite=Strict");
    expect(csrf).toContain("SameSite=Strict");
    // The CSRF token must stay readable by the dashboard, which sends it back in a header.
    expect(csrf).not.toContain("HttpOnly");
    expect(csrf.startsWith(`${CSRF_COOKIE}=`)).toBe(true);
  });

  it("invalidates every session when the password changes", async () => {
    const first = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const second = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const token = /gr_admin_session=([^;]+)/.exec(first.cookies[0] as string)?.[1] as string;
    const admin = await authenticateAdmin(env, cookieRequest(token));

    await changePassword(env, admin as NonNullable<typeof admin>, {
      currentPassword: "correct horse battery",
      newPassword: "another long passphrase",
    });

    expect(await authenticateAdmin(env, cookieRequest(token))).toBeNull();
    expect(state.sessions.filter((row) => row.revoked_at === null)).toHaveLength(0);
    expect(state.sessions.some((row) => row.id === second.sessionId)).toBe(true);
  });

  it("revokes every session on demand, including the caller's", async () => {
    const first = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const second = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const token = /gr_admin_session=([^;]+)/.exec(first.cookies[0] as string)?.[1] as string;
    const admin = await authenticateAdmin(env, cookieRequest(token));

    await revokeEverySession(env, admin as NonNullable<typeof admin>);

    expect(await authenticateAdmin(env, cookieRequest(token))).toBeNull();
    const secondToken = /gr_admin_session=([^;]+)/.exec(second.cookies[0] as string)?.[1] as string;
    expect(await authenticateAdmin(env, cookieRequest(secondToken))).toBeNull();
  });

  it("does not depend on a session-signing secret", async () => {
    // The env has no SESSION_SECRET at all; sessions must work regardless.
    expect("SESSION_SECRET" in env).toBe(false);
    const result = await issueSession(env, "admin-1", "admin@example.com", null, null);
    const token = /gr_admin_session=([^;]+)/.exec(result.cookies[0] as string)?.[1] as string;
    expect(await authenticateAdmin(env, cookieRequest(token))).not.toBeNull();
  });
});
