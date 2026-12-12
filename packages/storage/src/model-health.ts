import type { D1Database } from "@cloudflare/workers-types";

export interface ModelHealthSample {
  providerId: string;
  accountId: string;
  modelId: string;
  message?: string | null;
  blockedUntil?: number | null;
}

/** Remember that this account cannot serve this model, so the router stops offering it. */
export async function upsertModelHealth(db: D1Database, sample: ModelHealthSample): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      `INSERT INTO model_health (provider_id, account_id, model_id, last_error, consecutive_failures, blocked_until, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(provider_id, account_id, model_id) DO UPDATE SET
         last_error = excluded.last_error,
         consecutive_failures = model_health.consecutive_failures + 1,
         blocked_until = COALESCE(excluded.blocked_until, model_health.blocked_until),
         updated_at = excluded.updated_at`,
    )
    .bind(
      sample.providerId,
      sample.accountId,
      sample.modelId,
      sample.message ?? null,
      sample.blockedUntil ?? null,
      now,
    )
    .run();
}

/** A success clears the record: the model works on this account again. */
export async function clearModelHealth(
  db: D1Database,
  key: { providerId: string; accountId: string; modelId: string },
): Promise<void> {
  await db
    .prepare(
      "DELETE FROM model_health WHERE provider_id = ? AND account_id = ? AND model_id = ? AND blocked_until IS NOT NULL",
    )
    .bind(key.providerId, key.accountId, key.modelId)
    .run();
}

/** Drop blocks that have expired so the table stays small and stale rows never resurface. */
export async function pruneModelHealth(db: D1Database, now = Date.now()): Promise<void> {
  await db.prepare("DELETE FROM model_health WHERE blocked_until IS NOT NULL AND blocked_until <= ?").bind(now).run();
}

export async function listBlockedModels(
  db: D1Database,
  now = Date.now(),
): Promise<Array<{ providerId: string; accountId: string; modelId: string; blockedUntil: number; lastError: string | null }>> {
  const rows = await db
    .prepare(
      "SELECT provider_id, account_id, model_id, blocked_until, last_error FROM model_health WHERE blocked_until IS NOT NULL AND blocked_until > ?",
    )
    .bind(now)
    .all<{ provider_id: string; account_id: string; model_id: string; blocked_until: number; last_error: string | null }>();
  return (rows.results ?? []).map((row) => ({
    providerId: row.provider_id,
    accountId: row.account_id,
    modelId: row.model_id,
    blockedUntil: row.blocked_until,
    lastError: row.last_error,
  }));
}
