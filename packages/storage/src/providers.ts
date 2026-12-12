import { all, bool, first, jsonParse, now, num, uuid } from "./db";

export interface ProviderRow {
  id: string;
  catalog_id: string;
  name: string;
  base_url: string;
  protocol: "openai" | "anthropic" | "gemini";
  auth_kind: "api_key" | "oauth" | "none";
  enabled: number;
  priority: number;
  timeout_ms: number;
  headers: string | null;
  oauth_config: string | null;
  supports_model_discovery: number;
  created_at: string;
  updated_at: string;
}

export interface AccountRow {
  id: string;
  provider_id: string;
  label: string;
  auth_kind: "api_key" | "oauth" | "none";
  credential_id: string | null;
  priority: number;
  weight: number;
  enabled: number;
  plan_label: string | null;
  quota_total: number | null;
  quota_used: number | null;
  quota_reset_at: string | null;
  last_used_at: string | null;
  consecutive_use_count: number;
  backoff_level: number;
  healthy: number;
  cooldown_until: number | null;
  latency_ms: number | null;
  cache_hit_rate: number | null;
  model_mode: string | null;
  model_include: string | null;
  model_exclude: string | null;
  models_selected: string | null;
  created_at: string;
  updated_at: string;
}

export async function listProviders(db: D1Database): Promise<ProviderRow[]> {
  return all<ProviderRow>(db.prepare("SELECT * FROM providers ORDER BY priority ASC, name ASC"));
}

export async function getProvider(db: D1Database, id: string) {
  return first<ProviderRow>(db.prepare("SELECT * FROM providers WHERE id = ?").bind(id));
}

export async function createProvider(
  db: D1Database,
  input: {
    id?: string;
    catalogId: string;
    name: string;
    baseUrl: string;
    protocol: ProviderRow["protocol"];
    authKind: ProviderRow["auth_kind"];
    priority?: number;
    timeoutMs?: number;
    headers?: Record<string, string>;
    oauthConfig?: unknown;
    supportsModelDiscovery?: boolean;
  },
) {
  const id = input.id ?? uuid();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO providers (id, catalog_id, name, base_url, protocol, auth_kind, enabled, priority, timeout_ms, headers, oauth_config, supports_model_discovery, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.catalogId,
      input.name,
      input.baseUrl,
      input.protocol,
      input.authKind,
      input.priority ?? 100,
      input.timeoutMs ?? 120000,
      input.headers ? JSON.stringify(input.headers) : null,
      input.oauthConfig ? JSON.stringify(input.oauthConfig) : null,
      input.supportsModelDiscovery ? 1 : 0,
      ts,
      ts,
    )
    .run();
  return id;
}

export async function updateProvider(
  db: D1Database,
  id: string,
  patch: Partial<{
    name: string;
    baseUrl: string;
    enabled: boolean;
    priority: number;
    timeoutMs: number;
    headers: Record<string, string> | null;
    oauthConfig: unknown;
  }>,
) {
  const current = await getProvider(db, id);
  if (!current) return false;
  const merged = {
    name: patch.name ?? current.name,
    baseUrl: patch.baseUrl ?? current.base_url,
    enabled: patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
    priority: patch.priority ?? current.priority,
    timeoutMs: patch.timeoutMs ?? current.timeout_ms,
    headers: patch.headers === undefined ? current.headers : patch.headers ? JSON.stringify(patch.headers) : null,
    oauthConfig:
      patch.oauthConfig === undefined
        ? current.oauth_config
        : patch.oauthConfig
          ? JSON.stringify(patch.oauthConfig)
          : null,
  };
  await db
    .prepare(
      `UPDATE providers SET name = ?, base_url = ?, enabled = ?, priority = ?, timeout_ms = ?, headers = ?, oauth_config = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      merged.name,
      merged.baseUrl,
      merged.enabled,
      merged.priority,
      merged.timeoutMs,
      merged.headers,
      merged.oauthConfig,
      now(),
      id,
    )
    .run();
  return true;
}

export async function deleteProvider(db: D1Database, id: string) {
  await db.prepare("DELETE FROM providers WHERE id = ?").bind(id).run();
}

export async function listAccounts(db: D1Database, providerId?: string): Promise<AccountRow[]> {
  if (providerId) {
    return all<AccountRow>(
      db
        .prepare("SELECT * FROM provider_accounts WHERE provider_id = ? ORDER BY priority ASC, label ASC")
        .bind(providerId),
    );
  }
  return all<AccountRow>(
    db.prepare("SELECT * FROM provider_accounts ORDER BY provider_id ASC, priority ASC"),
  );
}

export async function getAccount(db: D1Database, id: string) {
  return first<AccountRow>(db.prepare("SELECT * FROM provider_accounts WHERE id = ?").bind(id));
}

export async function createAccount(
  db: D1Database,
  input: {
    providerId: string;
    label: string;
    authKind: AccountRow["auth_kind"];
    credentialId?: string | null;
    priority?: number;
    weight?: number;
    planLabel?: string | null;
    quotaTotal?: number | null;
    quotaUsed?: number | null;
    quotaResetAt?: string | null;
  },
) {
  const id = uuid();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO provider_accounts (id, provider_id, label, auth_kind, credential_id, priority, weight, enabled, plan_label, quota_total, quota_used, quota_reset_at, consecutive_use_count, backoff_level, healthy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, 0, 0, 1, ?, ?)`,
    )
    .bind(
      id,
      input.providerId,
      input.label,
      input.authKind,
      input.credentialId ?? null,
      input.priority ?? 100,
      input.weight ?? 1,
      input.planLabel ?? null,
      input.quotaTotal ?? null,
      input.quotaUsed ?? 0,
      input.quotaResetAt ?? null,
      ts,
      ts,
    )
    .run();
  return id;
}

export async function updateAccount(
  db: D1Database,
  id: string,
  patch: Partial<{
    label: string;
    enabled: boolean;
    priority: number;
    weight: number;
    credentialId: string | null;
    planLabel: string | null;
    quotaTotal: number | null;
    quotaUsed: number | null;
    quotaResetAt: string | null;
    healthy: boolean;
    cooldownUntil: number | null;
    latencyMs: number | null;
    cacheHitRate: number | null;
    backoffLevel: number;
    modelMode: string;
    modelInclude: string[] | null;
    modelExclude: string[] | null;
    modelsSelected: string[] | null;
  }>,
) {
  const current = await getAccount(db, id);
  if (!current) return false;
  await db
    .prepare(
      `UPDATE provider_accounts SET label = ?, enabled = ?, priority = ?, weight = ?, credential_id = ?, plan_label = ?,
        quota_total = ?, quota_used = ?, quota_reset_at = ?, healthy = ?, cooldown_until = ?, latency_ms = ?,
        cache_hit_rate = ?, backoff_level = ?, model_mode = ?, model_include = ?, model_exclude = ?,
        models_selected = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      patch.label ?? current.label,
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      patch.priority ?? current.priority,
      patch.weight ?? current.weight,
      patch.credentialId === undefined ? current.credential_id : patch.credentialId,
      patch.planLabel === undefined ? current.plan_label : patch.planLabel,
      patch.quotaTotal === undefined ? current.quota_total : patch.quotaTotal,
      patch.quotaUsed === undefined ? current.quota_used : patch.quotaUsed,
      patch.quotaResetAt === undefined ? current.quota_reset_at : patch.quotaResetAt,
      patch.healthy === undefined ? current.healthy : patch.healthy ? 1 : 0,
      patch.cooldownUntil === undefined ? current.cooldown_until : patch.cooldownUntil,
      patch.latencyMs === undefined ? current.latency_ms : patch.latencyMs,
      patch.cacheHitRate === undefined ? current.cache_hit_rate : patch.cacheHitRate,
      patch.backoffLevel ?? current.backoff_level,
      patch.modelMode ?? current.model_mode ?? "all",
      patch.modelInclude === undefined ? current.model_include : JSON.stringify(patch.modelInclude ?? []),
      patch.modelExclude === undefined ? current.model_exclude : JSON.stringify(patch.modelExclude ?? []),
      patch.modelsSelected === undefined ? current.models_selected : JSON.stringify(patch.modelsSelected ?? []),
      now(),
      id,
    )
    .run();
  return true;
}

export async function deleteAccount(db: D1Database, id: string) {
  await db.prepare("DELETE FROM provider_accounts WHERE id = ?").bind(id).run();
}

export async function markAccountUsed(db: D1Database, id: string, latencyMs: number) {
  await db
    .prepare(
      `UPDATE provider_accounts SET last_used_at = ?, consecutive_use_count = consecutive_use_count + 1,
        latency_ms = ?, backoff_level = 0, healthy = 1, cooldown_until = NULL, updated_at = ? WHERE id = ?`,
    )
    .bind(now(), Math.round(latencyMs), now(), id)
    .run();
}

export async function markAccountFailure(db: D1Database, id: string, cooldownUntil: number | null) {
  await db
    .prepare(
      `UPDATE provider_accounts SET backoff_level = backoff_level + 1, healthy = 0,
        cooldown_until = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(cooldownUntil, now(), id)
    .run();
}

/** Releases accounts whose cooldown has elapsed so they rejoin the pool and stop showing as degraded. */
export async function clearExpiredCooldowns(db: D1Database): Promise<number> {
  const result = await db
    .prepare(
      `UPDATE provider_accounts SET healthy = 1, backoff_level = 0, cooldown_until = NULL, updated_at = ?
       WHERE cooldown_until IS NOT NULL AND cooldown_until <= ?`,
    )
    .bind(now(), now())
    .run();
  return result.meta.changes ?? 0;
}

export interface CredentialRow {
  id: string;
  provider_id: string;
  account_id: string | null;
  kind: "api_key" | "oauth";
  ciphertext: string;
  refresh_ciphertext: string | null;
  expires_at: string | null;
  scopes: string | null;
  created_at: string;
  updated_at: string;
}

export async function createCredential(
  db: D1Database,
  input: {
    providerId: string;
    accountId?: string | null;
    kind: "api_key" | "oauth";
    ciphertext: string;
    refreshCiphertext?: string | null;
    expiresAt?: string | null;
    scopes?: string | null;
  },
) {
  const id = uuid();
  const ts = now();
  await db
    .prepare(
      `INSERT INTO provider_credentials (id, provider_id, account_id, kind, ciphertext, refresh_ciphertext, expires_at, scopes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.providerId,
      input.accountId ?? null,
      input.kind,
      input.ciphertext,
      input.refreshCiphertext ?? null,
      input.expiresAt ?? null,
      input.scopes ?? null,
      ts,
      ts,
    )
    .run();
  return id;
}

export async function getCredential(db: D1Database, id: string) {
  return first<CredentialRow>(db.prepare("SELECT * FROM provider_credentials WHERE id = ?").bind(id));
}

export async function updateCredential(
  db: D1Database,
  id: string,
  patch: { ciphertext?: string; refreshCiphertext?: string | null; expiresAt?: string | null },
) {
  const current = await getCredential(db, id);
  if (!current) return false;
  await db
    .prepare(
      "UPDATE provider_credentials SET ciphertext = ?, refresh_ciphertext = ?, expires_at = ?, updated_at = ? WHERE id = ?",
    )
    .bind(
      patch.ciphertext ?? current.ciphertext,
      patch.refreshCiphertext === undefined ? current.refresh_ciphertext : patch.refreshCiphertext,
      patch.expiresAt === undefined ? current.expires_at : patch.expiresAt,
      now(),
      id,
    )
    .run();
  return true;
}

export async function deleteCredential(db: D1Database, id: string) {
  await db.prepare("DELETE FROM provider_credentials WHERE id = ?").bind(id).run();
}

export async function listCredentials(db: D1Database) {
  return all<CredentialRow>(db.prepare("SELECT * FROM provider_credentials"));
}

export function providerView(row: ProviderRow) {
  return {
    id: row.id,
    catalogId: row.catalog_id,
    name: row.name,
    baseUrl: row.base_url,
    protocol: row.protocol,
    authKind: row.auth_kind,
    enabled: bool(row.enabled),
    priority: num(row.priority),
    timeoutMs: num(row.timeout_ms, 120000),
    headers: jsonParse<Record<string, string>>(row.headers, {}),
    supportsOAuth: Boolean(row.oauth_config),
    supportsModelDiscovery: bool(row.supports_model_discovery),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function accountView(row: AccountRow) {
  return {
    id: row.id,
    providerId: row.provider_id,
    label: row.label,
    authKind: row.auth_kind,
    hasCredential: Boolean(row.credential_id),
    credentialId: row.credential_id,
    priority: num(row.priority),
    weight: num(row.weight, 1),
    enabled: bool(row.enabled),
    planLabel: row.plan_label,
    quotaTotal: row.quota_total,
    quotaUsed: row.quota_used,
    quotaResetAt: row.quota_reset_at,
    lastUsedAt: row.last_used_at,
    consecutiveUseCount: num(row.consecutive_use_count),
    backoffLevel: num(row.backoff_level),
    healthy: bool(row.healthy),
    cooldownUntil: row.cooldown_until,
    latencyMs: row.latency_ms,
    cacheHitRate: row.cache_hit_rate,
    modelMode: row.model_mode ?? "all",
    modelInclude: jsonParse<string[]>(row.model_include, []),
    modelExclude: jsonParse<string[]>(row.model_exclude, []),
    modelsSelected: jsonParse<string[]>(row.models_selected, []),
    createdAt: row.created_at,
  };
}
