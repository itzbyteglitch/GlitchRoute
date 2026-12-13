import { Coordinator } from "../apps/gateway/src/coordinator";
import type { Env, RequestContext } from "../apps/gateway/src/env";
import type { ClientIdentity } from "../apps/gateway/src/auth/client";
import type { ApiKeyPolicy } from "@glitchroute/storage";

/**
 * Test doubles for the D1 and Durable Object surfaces. They are deliberately dumb: they answer SQL
 * by table name and store values in a Map, so the code under test is the real storage and
 * coordination code rather than a stub of it.
 */

type Row = Record<string, unknown>;

export interface FakeDbOptions {
  tables?: Record<string, Row[]>;
  /** Rows returned by a statement whose SQL matches this pattern, checked before table lookup. */
  overrides?: Array<{ match: RegExp; rows: Row[] }>;
  /** Receives every statement, so a test can assert what was persisted. */
  log?: Array<{ sql: string; args: unknown[] }>;
}

function rowsFor(sql: string, options: FakeDbOptions): Row[] {
  for (const override of options.overrides ?? []) {
    if (override.match.test(sql)) return override.rows;
  }
  const table = /\bFROM\s+([a-z_]+)/i.exec(sql)?.[1];
  return table ? (options.tables?.[table] ?? []) : [];
}

export function fakeDb(options: FakeDbOptions = {}) {
  const log = options.log ?? [];
  return {
    prepare(sql: string) {
      const statement = {
        sql,
        args: [] as unknown[],
        bind(...args: unknown[]) {
          statement.args = args;
          return statement;
        },
        async all<T>() {
          log.push({ sql, args: statement.args });
          return { results: rowsFor(sql, options) as T[], success: true };
        },
        async first<T>() {
          log.push({ sql, args: statement.args });
          return (rowsFor(sql, options)[0] ?? null) as T | null;
        },
        async run() {
          log.push({ sql, args: statement.args });
          return { meta: { changes: 1 }, results: [], success: true };
        },
      };
      return statement;
    },
  } as unknown as Env["DB"];
}

export function fakeCache() {
  const store = new Map<string, unknown>();
  return {
    async get(key: string) {
      return store.get(key) ?? null;
    },
    async put(key: string, value: unknown) {
      store.set(key, value);
    },
    async delete(key: string) {
      store.delete(key);
    },
  } as unknown as Env["CACHE"];
}

/** A real Coordinator backed by an in-memory Durable Object storage map. */
export function fakeCoordinator() {
  const store = new Map<string, unknown>();
  const state = {
    storage: {
      async get(key: string) {
        return store.get(key);
      },
      async put(key: string, value: unknown) {
        store.set(key, value);
      },
      async delete(key: string) {
        store.delete(key);
      },
    },
  } as unknown as DurableObjectState;
  const instance = new Coordinator(state, {});
  return {
    instance,
    store,
    namespace: {
      idFromName: (name: string) => name,
      get: () => ({ fetch: (input: RequestInfo | URL, init?: RequestInit) => instance.fetch(new Request(input, init)) }),
    } as unknown as Env["COORDINATOR"],
  };
}

export function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    DB: fakeDb(),
    CACHE: fakeCache(),
    COORDINATOR: fakeCoordinator().namespace,
    ENCRYPTION_KEY: "test-key",
    ENVIRONMENT: "test",
    ...overrides,
  } as Env;
}

export function fakeContext(env: Env, request = new Request("https://gateway.test/v1/chat/completions")): RequestContext {
  const url = new URL(request.url);
  return {
    env,
    request,
    url,
    requestId: "req-test",
    ip: "127.0.0.1",
    userAgent: "vitest",
    waitUntil: () => undefined,
  };
}

export function identity(policy: Partial<ApiKeyPolicy> = {}, id = "key-1"): ClientIdentity {
  return {
    key: {
      id,
      name: "test key",
      key_prefix: "abcdefgh",
      key_hash: "hash",
      enabled: 1,
      revoked_at: null,
      expires_at: null,
      created_at: new Date().toISOString(),
      last_used_at: null,
    },
    policy: {
      key_id: id,
      allowed_models: null,
      allowed_combos: null,
      max_requests_per_minute: null,
      max_requests_per_day: null,
      max_tokens_per_day: null,
      max_concurrent: null,
      ...policy,
    },
  };
}

/** A single provider + account + model, enough for the resolver to produce one candidate. */
export function routingTables(modelId = "model-a", providerId = "provider-a") {
  return {
    providers: [
      {
        id: providerId,
        name: "Provider A",
        base_url: "https://api.example.com/v1",
        protocol: "openai",
        enabled: 1,
        priority: 100,
        timeout_ms: 120000,
      },
    ],
    provider_accounts: [
      {
        id: "account-a",
        provider_id: providerId,
        label: "main",
        enabled: 1,
        priority: 100,
        weight: 1,
        auth_kind: "none",
        credential_id: null,
        healthy: 1,
        consecutive_use_count: 0,
        backoff_level: 0,
      },
    ],
    models: [
      {
        id: `catalog-${modelId}`,
        provider_id: providerId,
        model_id: modelId,
        display_name: modelId,
        capabilities: JSON.stringify({
          chat: true,
          streaming: true,
          tools: true,
          structuredOutput: true,
          vision: false,
          audioInput: false,
          audioOutput: false,
          embeddings: false,
          imageGeneration: false,
        }),
        context_tokens: 128000,
        input_cost_per_mtok: 1,
        output_cost_per_mtok: 2,
        enabled: 1,
      },
    ],
    combos: [] as Row[],
    combo_candidates: [] as Row[],
    aliases: [] as Row[],
    provider_health: [] as Row[],
    model_health: [] as Row[],
    system_settings: [] as Row[],
    routing_policies: [] as Row[],
  };
}
