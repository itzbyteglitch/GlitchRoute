import { all, bool, first, jsonParse, now, num } from "./db";

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  enabled: number;
  revoked_at: string | null;
  expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
}

export interface ApiKeyPolicy {
  key_id: string;
  allowed_models: string[] | null;
  allowed_combos: string[] | null;
  max_requests_per_minute: number | null;
  max_requests_per_day: number | null;
  max_tokens_per_day: number | null;
  max_concurrent: number | null;
}

export interface ApiKeyView {
  id: string;
  name: string;
  keyPrefix: string;
  masked: string;
  enabled: boolean;
  revokedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  policy: Omit<ApiKeyPolicy, "key_id">;
  usage: { requests: number; tokens: number; lastDay: string | null };
}

export const DEFAULT_POLICY = {
  allowed_models: null,
  allowed_combos: null,
  max_requests_per_minute: null,
  max_requests_per_day: null,
  max_tokens_per_day: null,
  max_concurrent: null,
} satisfies Omit<ApiKeyPolicy, "key_id">;

export async function createApiKey(
  db: D1Database,
  input: {
    name: string;
    keyId: string;
    keyHash: string;
    keyPrefix: string;
    expiresAt: string | null;
    policy?: Partial<Omit<ApiKeyPolicy, "key_id">>;
  },
) {
  const ts = now();
  await db
    .prepare(
      `INSERT INTO api_keys (id, name, key_prefix, key_hash, enabled, expires_at, created_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)`,
    )
    .bind(input.keyId, input.name, input.keyPrefix, input.keyHash, input.expiresAt, ts)
    .run();
  const policy = { ...DEFAULT_POLICY, ...input.policy };
  await db
    .prepare(
      `INSERT INTO api_key_policies (key_id, allowed_models, allowed_combos, max_requests_per_minute, max_requests_per_day, max_tokens_per_day, max_concurrent, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.keyId,
      isUnrestrictedList(policy.allowed_models) ? null : JSON.stringify(policy.allowed_models),
      isUnrestrictedList(policy.allowed_combos) ? null : JSON.stringify(policy.allowed_combos),
      policy.max_requests_per_minute ?? null,
      policy.max_requests_per_day ?? null,
      policy.max_tokens_per_day ?? null,
      policy.max_concurrent ?? null,
      ts,
    )
    .run();
}

export async function listApiKeys(db: D1Database): Promise<ApiKeyView[]> {
  const rows = await all<ApiKeyRow & Record<string, unknown>>(
    db.prepare(
      `SELECT k.*, p.allowed_models, p.allowed_combos, p.max_requests_per_minute, p.max_requests_per_day,
              p.max_tokens_per_day, p.max_concurrent
       FROM api_keys k LEFT JOIN api_key_policies p ON p.key_id = k.id
       ORDER BY k.created_at DESC`,
    ),
  );
  const usage = await all<{ key_id: string; requests: number; tokens: number; last_day: string }>(
    db.prepare(
      `SELECT key_id, SUM(requests) AS requests, SUM(total_tokens) AS tokens, MAX(day) AS last_day
       FROM usage_summaries WHERE key_id IS NOT NULL GROUP BY key_id`,
    ),
  );
  const usageMap = new Map(usage.map((u) => [u.key_id, u]));
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    masked: `sk_gr_${row.key_prefix}${"•".repeat(16)}`,
    enabled: bool(row.enabled),
    revokedAt: row.revoked_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    policy: {
      allowed_models: jsonParse<string[] | null>(row.allowed_models, null),
      allowed_combos: jsonParse<string[] | null>(row.allowed_combos, null),
      max_requests_per_minute:
        row.max_requests_per_minute == null ? null : num(row.max_requests_per_minute),
      max_requests_per_day: row.max_requests_per_day == null ? null : num(row.max_requests_per_day),
      max_tokens_per_day: row.max_tokens_per_day == null ? null : num(row.max_tokens_per_day),
      max_concurrent: row.max_concurrent == null ? null : num(row.max_concurrent),
    },
    usage: {
      requests: num(usageMap.get(row.id)?.requests),
      tokens: num(usageMap.get(row.id)?.tokens),
      lastDay: usageMap.get(row.id)?.last_day ?? null,
    },
  }));
}

export async function getApiKeyPolicy(db: D1Database, keyId: string): Promise<ApiKeyPolicy> {
  const row = await first<Record<string, unknown>>(
    db.prepare("SELECT * FROM api_key_policies WHERE key_id = ?").bind(keyId),
  );
  return {
    key_id: keyId,
    allowed_models: jsonParse<string[] | null>(row?.allowed_models, null),
    allowed_combos: jsonParse<string[] | null>(row?.allowed_combos, null),
    max_requests_per_minute: row?.max_requests_per_minute == null ? null : num(row.max_requests_per_minute),
    max_requests_per_day: row?.max_requests_per_day == null ? null : num(row.max_requests_per_day),
    max_tokens_per_day: row?.max_tokens_per_day == null ? null : num(row.max_tokens_per_day),
    max_concurrent: row?.max_concurrent == null ? null : num(row.max_concurrent),
  };
}

/** A patch key that is absent means "leave it alone"; an explicit `null` means "clear it". */
export type ApiKeyPolicyPatch = Partial<Omit<ApiKeyPolicy, "key_id">>;

function isUnrestrictedList(value: string[] | null): boolean {
  return value === null || value.length === 0;
}

/**
 * Merges a patch over the stored policy. `undefined` leaves a field untouched, `null` clears it and
 * an empty list is stored as `null` because both mean "no restriction" to the authorizer.
 */
export async function updateApiKeyPolicy(
  db: D1Database,
  keyId: string,
  patch: ApiKeyPolicyPatch,
) {
  const current = await getApiKeyPolicy(db, keyId);
  const merged = {
    allowed_models: patch.allowed_models === undefined ? current.allowed_models : patch.allowed_models,
    allowed_combos: patch.allowed_combos === undefined ? current.allowed_combos : patch.allowed_combos,
    max_requests_per_minute:
      patch.max_requests_per_minute === undefined ? current.max_requests_per_minute : patch.max_requests_per_minute,
    max_requests_per_day:
      patch.max_requests_per_day === undefined ? current.max_requests_per_day : patch.max_requests_per_day,
    max_tokens_per_day:
      patch.max_tokens_per_day === undefined ? current.max_tokens_per_day : patch.max_tokens_per_day,
    max_concurrent: patch.max_concurrent === undefined ? current.max_concurrent : patch.max_concurrent,
  };
  await db
    .prepare(
      `INSERT INTO api_key_policies (key_id, allowed_models, allowed_combos, max_requests_per_minute, max_requests_per_day, max_tokens_per_day, max_concurrent, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(key_id) DO UPDATE SET
         allowed_models = excluded.allowed_models,
         allowed_combos = excluded.allowed_combos,
         max_requests_per_minute = excluded.max_requests_per_minute,
         max_requests_per_day = excluded.max_requests_per_day,
         max_tokens_per_day = excluded.max_tokens_per_day,
         max_concurrent = excluded.max_concurrent,
         updated_at = excluded.updated_at`,
    )
    .bind(
      keyId,
      isUnrestrictedList(merged.allowed_models) ? null : JSON.stringify(merged.allowed_models),
      isUnrestrictedList(merged.allowed_combos) ? null : JSON.stringify(merged.allowed_combos),
      merged.max_requests_per_minute ?? null,
      merged.max_requests_per_day ?? null,
      merged.max_tokens_per_day ?? null,
      merged.max_concurrent ?? null,
      now(),
    )
    .run();
}

export async function findApiKeyByPrefix(db: D1Database, prefix: string) {
  return all<ApiKeyRow>(db.prepare("SELECT * FROM api_keys WHERE key_prefix = ? LIMIT 5").bind(prefix));
}

export async function getApiKeyById(db: D1Database, id: string) {
  return first<ApiKeyRow>(db.prepare("SELECT * FROM api_keys WHERE id = ?").bind(id));
}

export async function setApiKeyEnabled(db: D1Database, id: string, enabled: boolean) {
  await db.prepare("UPDATE api_keys SET enabled = ? WHERE id = ?").bind(enabled ? 1 : 0, id).run();
}

export async function revokeApiKey(db: D1Database, id: string) {
  await db.prepare("UPDATE api_keys SET enabled = 0, revoked_at = ? WHERE id = ?").bind(now(), id).run();
}

export async function deleteApiKey(db: D1Database, id: string) {
  await db.prepare("DELETE FROM api_keys WHERE id = ?").bind(id).run();
}

export async function touchApiKey(db: D1Database, id: string) {
  await db.prepare("UPDATE api_keys SET last_used_at = ? WHERE id = ?").bind(now(), id).run();
}

export async function renameApiKey(db: D1Database, id: string, name: string) {
  await db.prepare("UPDATE api_keys SET name = ? WHERE id = ?").bind(name, id).run();
}

export async function setApiKeyExpiry(db: D1Database, id: string, expiresAt: string | null) {
  await db.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").bind(expiresAt, id).run();
}
