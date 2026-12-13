import { beforeEach, describe, expect, it } from "vitest";
import { handleKeyRoutes } from "../apps/gateway/src/routes/admin-keys";
import { CSRF_HEADER, SESSION_COOKIE, sha256Hex } from "@glitchroute/shared";
import type { Env, RequestContext } from "../apps/gateway/src/env";
import { fakeCache } from "./fakes";
import { assertRouteAllowed } from "../apps/gateway/src/auth/policy";
import { identity as clientIdentity } from "./fakes";

/**
 * GR-002 regression suite. These tests go through the real route handlers and the real storage
 * layer against an in-memory D1, then read the rows back: a PATCH that returns `{ ok: true }` while
 * having quietly cleared a restriction is exactly the bug being tested for.
 */

type Row = Record<string, unknown>;

interface Db {
  keys: Map<string, Row>;
  policies: Map<string, Row>;
  admin: Row[];
  sessions: Row[];
}

function makeDb(): { db: Env["DB"]; state: Db } {
  const state: Db = { keys: new Map(), policies: new Map(), admin: [], sessions: [] };

  const statement = (sql: string, args: unknown[]) => ({
    bind: (...next: unknown[]) => statement(sql, next),
    async all<T>() {
      return { results: [] as T[], success: true };
    },
    async first<T>() {
      if (/FROM api_key_policies WHERE key_id = \?/i.test(sql)) return (state.policies.get(String(args[0])) ?? null) as T | null;
      if (/FROM api_keys WHERE id = \?/i.test(sql)) return (state.keys.get(String(args[0])) ?? null) as T | null;
      if (/FROM admin_sessions WHERE token_hash = \?/i.test(sql)) {
        return (state.sessions.find((row) => row.token_hash === args[0]) ?? null) as T | null;
      }
      if (/FROM admin WHERE id = \?/i.test(sql)) {
        return (state.admin.find((row) => row.id === args[0]) ?? null) as T | null;
      }
      return null;
    },
    async run() {
      if (/INSERT INTO api_key_policies/i.test(sql)) {
        const [key_id, allowed_models, allowed_combos, rpm, rpd, tpd, concurrent] = args;
        state.policies.set(String(key_id), {
          key_id,
          allowed_models: allowed_models ?? null,
          allowed_combos: allowed_combos ?? null,
          max_requests_per_minute: rpm ?? null,
          max_requests_per_day: rpd ?? null,
          max_tokens_per_day: tpd ?? null,
          max_concurrent: concurrent ?? null,
        });
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/INSERT INTO api_keys/i.test(sql)) {
        const [id, name, key_prefix, key_hash, enabled, expires_at, created_at] = args;
        state.keys.set(String(id), {
          id,
          name,
          key_prefix,
          key_hash,
          enabled,
          revoked_at: null,
          expires_at,
          created_at,
          last_used_at: null,
        });
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE api_keys SET enabled = 0, revoked_at = \?/i.test(sql)) {
        const row = state.keys.get(String(args[1]));
        if (row) {
          row.enabled = 0;
          row.revoked_at = args[0];
        }
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE api_keys SET name = \?/i.test(sql)) {
        const row = state.keys.get(String(args[1]));
        if (row) row.name = args[0];
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE api_keys SET enabled = \?/i.test(sql)) {
        const row = state.keys.get(String(args[1]));
        if (row) row.enabled = args[0];
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/UPDATE api_keys SET expires_at = \?/i.test(sql)) {
        const row = state.keys.get(String(args[1]));
        if (row) row.expires_at = args[0];
        return { meta: { changes: 1 }, results: [], success: true };
      }
      if (/INSERT INTO audit_logs/i.test(sql)) {
        return { meta: { changes: 1 }, results: [], success: true };
      }
      throw new Error(`unhandled statement: ${sql}`);
    },
  });

  return {
    db: { prepare: (sql: string) => statement(sql, []) } as unknown as Env["DB"],
    state,
  };
}

const ADMIN = { id: "admin-1", email: "admin@example.com", password_hash: "x" };
const SESSION_TOKEN = "session-token-for-tests";
const CSRF = "csrf-token-for-tests";

async function setup() {
  const { db, state } = makeDb();
  state.admin.push(ADMIN);
  state.sessions.push({
    id: "session-1",
    admin_id: ADMIN.id,
    token_hash: await sha256Hex(SESSION_TOKEN),
    csrf_token: CSRF,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    revoked_at: null,
    ip: "127.0.0.1",
    user_agent: "vitest",
  });
  state.keys.set("key-1", {
    id: "key-1",
    name: "restricted",
    key_prefix: "abcdefgh",
    key_hash: "hash",
    enabled: 1,
    revoked_at: null,
    expires_at: null,
    created_at: new Date().toISOString(),
    last_used_at: null,
  });
  state.policies.set("key-1", {
    key_id: "key-1",
    allowed_models: JSON.stringify(["gpt-4o"]),
    allowed_combos: JSON.stringify(["fast"]),
    max_requests_per_minute: 10,
    max_requests_per_day: 100,
    max_tokens_per_day: 5000,
    max_concurrent: 2,
  });
  const env = { DB: db, CACHE: fakeCache(), ENCRYPTION_KEY: "k", ENVIRONMENT: "test" } as unknown as Env;
  return { env, state };
}

function ctx(env: Env, method: string, path: string, body?: unknown): RequestContext {
  const request = new Request(`https://gateway.test${path}`, {
    method,
    headers: {
      cookie: `${SESSION_COOKIE}=${SESSION_TOKEN}`,
      [CSRF_HEADER]: CSRF,
      "content-type": "application/json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {
    env,
    request,
    url: new URL(request.url),
    requestId: "req-test",
    ip: "127.0.0.1",
    userAgent: "vitest",
    waitUntil: () => undefined,
  };
}

function policy(state: Db, keyId: string) {
  const row = state.policies.get(keyId);
  if (!row) throw new Error("missing policy");
  const parse = (value: unknown) => (typeof value === "string" ? JSON.parse(value) : value);
  return {
    allowed_models: parse(row.allowed_models),
    allowed_combos: parse(row.allowed_combos),
    max_requests_per_minute: row.max_requests_per_minute,
    max_requests_per_day: row.max_requests_per_day,
    max_tokens_per_day: row.max_tokens_per_day,
    max_concurrent: row.max_concurrent,
  };
}

describe("GR-002 partial policy updates", () => {
  let env: Env;
  let state: Db;

  beforeEach(async () => {
    ({ env, state } = await setup());
  });

  it("changing only the request-per-minute limit leaves every other restriction intact", async () => {
    const response = await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { maxRequestsPerMinute: 50 }), "/admin/api/api-keys/key-1");
    expect(response?.status).toBe(200);
    expect(policy(state, "key-1")).toEqual({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_requests_per_minute: 50,
      max_requests_per_day: 100,
      max_tokens_per_day: 5000,
      max_concurrent: 2,
    });
  });

  it("changing only the model allowlist leaves the quota limits intact", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { allowedModels: ["claude-3-opus"] }), "/admin/api/api-keys/key-1");
    expect(policy(state, "key-1")).toEqual({
      allowed_models: ["claude-3-opus"],
      allowed_combos: ["fast"],
      max_requests_per_minute: 10,
      max_requests_per_day: 100,
      max_tokens_per_day: 5000,
      max_concurrent: 2,
    });
  });

  it("changing only the token quota leaves the model restrictions intact", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { maxTokensPerDay: 9000 }), "/admin/api/api-keys/key-1");
    expect(policy(state, "key-1")).toMatchObject({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_tokens_per_day: 9000,
    });
  });

  it("changing only the concurrency limit leaves the model restrictions intact", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { maxConcurrent: 8 }), "/admin/api/api-keys/key-1");
    expect(policy(state, "key-1")).toMatchObject({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_concurrent: 8,
    });
  });

  it("clears one field when it is sent explicitly as null", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { allowedCombos: null }), "/admin/api/api-keys/key-1");
    expect(policy(state, "key-1")).toMatchObject({
      allowed_models: ["gpt-4o"],
      allowed_combos: null,
      max_requests_per_minute: 10,
    });
  });

  it("treats an empty list as clearing the restriction, not as deny-all", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { allowedModels: [] }), "/admin/api/api-keys/key-1");
    expect(policy(state, "key-1").allowed_models).toBeNull();
  });

  it("renaming a key touches no policy field at all", async () => {
    await handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { name: "renamed" }), "/admin/api/api-keys/key-1");
    expect(state.keys.get("key-1")?.name).toBe("renamed");
    expect(policy(state, "key-1")).toEqual({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_requests_per_minute: 10,
      max_requests_per_day: 100,
      max_tokens_per_day: 5000,
      max_concurrent: 2,
    });
  });

  it("rejects a malformed policy without writing anything", async () => {
    await expect(
      handleKeyRoutes(env, ctx(env, "PATCH", "/admin/api/api-keys/key-1", { allowedModels: "gpt-4o" }), "/admin/api/api-keys/key-1"),
    ).rejects.toThrow(/must be an array/);
    expect(policy(state, "key-1").allowed_models).toEqual(["gpt-4o"]);
  });
});

describe("GR-002 rotation", () => {
  let env: Env;
  let state: Db;

  beforeEach(async () => {
    ({ env, state } = await setup());
  });

  it("rotating without a body inherits the whole policy", async () => {
    const response = await handleKeyRoutes(env, ctx(env, "POST", "/admin/api/api-keys/key-1/rotate", {}), "/admin/api/api-keys/key-1/rotate");
    const body = (await response?.json()) as { id: string };
    expect(policy(state, body.id)).toEqual({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_requests_per_minute: 10,
      max_requests_per_day: 100,
      max_tokens_per_day: 5000,
      max_concurrent: 2,
    });
  });

  it("rotating with an explicit policy applies only the named fields", async () => {
    const response = await handleKeyRoutes(
      env,
      ctx(env, "POST", "/admin/api/api-keys/key-1/rotate", { maxTokensPerDay: 2500 }),
      "/admin/api/api-keys/key-1/rotate",
    );
    const body = (await response?.json()) as { id: string };
    expect(policy(state, body.id)).toEqual({
      allowed_models: ["gpt-4o"],
      allowed_combos: ["fast"],
      max_requests_per_minute: 10,
      max_requests_per_day: 100,
      max_tokens_per_day: 2500,
      max_concurrent: 2,
    });
  });

  it("keeps the replacement key subject to the inherited restriction", async () => {
    const response = await handleKeyRoutes(env, ctx(env, "POST", "/admin/api/api-keys/key-1/rotate", {}), "/admin/api/api-keys/key-1/rotate");
    const body = (await response?.json()) as { id: string };
    const stored = policy(state, body.id);
    const replacement = clientIdentity(
      {
        allowed_models: stored.allowed_models,
        allowed_combos: stored.allowed_combos,
        max_requests_per_minute: stored.max_requests_per_minute as number | null,
        max_requests_per_day: stored.max_requests_per_day as number | null,
        max_tokens_per_day: stored.max_tokens_per_day as number | null,
        max_concurrent: stored.max_concurrent as number | null,
      },
      body.id,
    );
    expect(() =>
      assertRouteAllowed(replacement, {
        kind: "model",
        label: "claude-3-opus",
        candidates: [{ model: "claude-3-opus", upstreamModel: "claude-3-opus" }],
      }),
    ).toThrow(/not permitted/);
    expect(() =>
      assertRouteAllowed(replacement, {
        kind: "model",
        label: "gpt-4o",
        candidates: [{ model: "gpt-4o", upstreamModel: "gpt-4o" }],
      }),
    ).not.toThrow();
  });

  it("revokes the old key and leaves it disabled", async () => {
    await handleKeyRoutes(env, ctx(env, "POST", "/admin/api/api-keys/key-1/rotate", {}), "/admin/api/api-keys/key-1/rotate");
    const old = state.keys.get("key-1");
    expect(old?.enabled).toBe(0);
    expect(old?.revoked_at).toBeTruthy();
  });
});
