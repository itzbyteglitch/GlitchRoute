import { AUDIT_RETENTION_DAYS, AUDIT_RETENTION_MAX_DAYS } from "@glitchroute/shared";
import { all, first, now, num, uuid } from "./db";

export interface UsageInput {
  requestId: string;
  keyId: string | null;
  providerId: string | null;
  accountId: string | null;
  model: string | null;
  /** Upstream model id that actually answered, when a call succeeded. */
  resolvedModel?: string | null;
  status: number;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  errorCategory: string | null;
}

export async function recordUsage(db: D1Database, input: UsageInput) {
  const ts = now();
  const day = ts.slice(0, 10);
  const success = input.status >= 200 && input.status < 400 ? 1 : 0;
  await db
    .prepare(
      `INSERT INTO usage_records (id, request_id, key_id, provider_id, account_id, model, status, latency_ms,
        prompt_tokens, completion_tokens, total_tokens, cost_usd, error_category, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuid(),
      input.requestId,
      input.keyId,
      input.providerId,
      input.accountId,
      input.model,
      input.status,
      Math.round(input.latencyMs),
      input.promptTokens,
      input.completionTokens,
      input.promptTokens + input.completionTokens,
      input.costUsd,
      input.errorCategory,
      ts,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO usage_summaries (id, day, key_id, provider_id, model, resolved_model, requests, successes, failures,
        prompt_tokens, completion_tokens, total_tokens, latency_ms_total)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(day, key_id, provider_id, model, resolved_model) DO UPDATE SET
         requests = requests + 1,
         successes = successes + excluded.successes,
         failures = failures + excluded.failures,
         prompt_tokens = prompt_tokens + excluded.prompt_tokens,
         completion_tokens = completion_tokens + excluded.completion_tokens,
         total_tokens = total_tokens + excluded.total_tokens,
         latency_ms_total = latency_ms_total + excluded.latency_ms_total`,
    )
    .bind(
      uuid(),
      day,
      input.keyId,
      input.providerId,
      input.model,
      input.resolvedModel ?? null,
      success,
      success ? 0 : 1,
      input.promptTokens,
      input.completionTokens,
      input.promptTokens + input.completionTokens,
      Math.round(input.latencyMs),
    )
    .run();
}

export interface LogInput {
  requestId: string;
  keyId: string | null;
  model: string | null;
  resolvedModel: string | null;
  providerId: string | null;
  accountId: string | null;
  protocol: string;
  stream: boolean;
  status: number;
  latencyMs: number;
  attempts: number;
  fallbackFrom: string | null;
  errorCategory: string | null;
  message: string | null;
}

export async function recordLog(db: D1Database, input: LogInput) {
  await db
    .prepare(
      `INSERT INTO request_logs (id, request_id, ts, key_id, model, resolved_model, provider_id, account_id,
        protocol, stream, status, latency_ms, attempts, fallback_from, error_category, message)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuid(),
      input.requestId,
      now(),
      input.keyId,
      input.model,
      input.resolvedModel,
      input.providerId,
      input.accountId,
      input.protocol,
      input.stream ? 1 : 0,
      input.status,
      Math.round(input.latencyMs),
      input.attempts,
      input.fallbackFrom,
      input.errorCategory,
      input.message ? input.message.slice(0, 1000) : null,
    )
    .run();
}

export async function listLogs(
  db: D1Database,
  limit = 100,
  filters: { status?: number; providerId?: string; model?: string; keyId?: string; search?: string } = {},
) {
  const clauses: string[] = [];
  const binds: unknown[] = [];
  if (filters.status !== undefined) {
    clauses.push("status = ?");
    binds.push(filters.status);
  }
  if (filters.providerId) {
    clauses.push("provider_id = ?");
    binds.push(filters.providerId);
  }
  if (filters.model) {
    clauses.push("model = ?");
    binds.push(filters.model);
  }
  if (filters.keyId) {
    clauses.push("key_id = ?");
    binds.push(filters.keyId);
  }
  if (filters.search) {
    clauses.push("(request_id LIKE ? OR resolved_model LIKE ? OR model LIKE ? OR message LIKE ?)");
    const like = `%${filters.search}%`;
    binds.push(like, like, like, like);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const stmt = db.prepare(`SELECT * FROM request_logs ${where} ORDER BY ts DESC LIMIT ?`);
  return all(stmt.bind(...binds, Math.min(limit, 500)));
}

export async function overview(db: D1Database) {
  const totals = await first<Record<string, unknown>>(
    db.prepare(
      `SELECT COUNT(*) AS requests,
              SUM(CASE WHEN status >= 200 AND status < 400 THEN 1 ELSE 0 END) AS successes,
              SUM(CASE WHEN status >= 400 THEN 1 ELSE 0 END) AS failures,
              AVG(latency_ms) AS avg_latency,
              SUM(total_tokens) AS tokens,
              SUM(cost_usd) AS cost
       FROM usage_records`,
    ),
  );
  const keys = await first<{ c: number }>(
    db.prepare("SELECT COUNT(*) AS c FROM api_keys WHERE enabled = 1 AND revoked_at IS NULL"),
  );
  const providers = await first<{ c: number }>(
    db.prepare("SELECT COUNT(*) AS c FROM providers WHERE enabled = 1"),
  );
  const models = await first<{ c: number }>(
    db.prepare("SELECT COUNT(*) AS c FROM models WHERE enabled = 1"),
  );
  const recent = await all<Record<string, unknown>>(
    db.prepare("SELECT * FROM request_logs ORDER BY ts DESC LIMIT 10"),
  );
  const health = await all<Record<string, unknown>>(
    db.prepare(
      `SELECT a.provider_id, p.name AS provider_name, COUNT(a.id) AS accounts,
              SUM(CASE WHEN a.healthy = 1 THEN 1 ELSE 0 END) AS healthy_accounts,
              AVG(a.latency_ms) AS avg_latency
       FROM provider_accounts a JOIN providers p ON p.id = a.provider_id
       GROUP BY a.provider_id`,
    ),
  );
  const daily = await all<Record<string, unknown>>(
    db.prepare(
      `SELECT day, SUM(requests) AS requests, SUM(successes) AS successes, SUM(failures) AS failures,
              SUM(total_tokens) AS tokens, SUM(latency_ms_total) AS latency_total
       FROM usage_summaries GROUP BY day ORDER BY day DESC LIMIT 14`,
    ),
  );
  return {
    requests: num(totals?.requests),
    successes: num(totals?.successes),
    failures: num(totals?.failures),
    avgLatencyMs: Math.round(num(totals?.avg_latency)),
    tokens: num(totals?.tokens),
    costUsd: num(totals?.cost),
    activeKeys: num(keys?.c),
    providers: num(providers?.c),
    models: num(models?.c),
    recentRequests: recent,
    providerHealth: health,
    daily: daily.reverse(),
  };
}

export async function analytics(db: D1Database, days = 14) {
  const window = Math.min(Math.max(Math.trunc(days), 1), 90);
  const dayMs = 864e5;
  const startOfToday = new Date(new Date().toISOString().slice(0, 10) + "T00:00:00.000Z").getTime();
  const since = new Date(startOfToday - (window - 1) * dayMs).toISOString().slice(0, 10);
  const previousSince = new Date(startOfToday - (window * 2 - 1) * dayMs).toISOString().slice(0, 10);

  const totalsSql = `SELECT COALESCE(SUM(requests), 0) AS requests, COALESCE(SUM(successes), 0) AS successes,
                            COALESCE(SUM(failures), 0) AS failures, COALESCE(SUM(total_tokens), 0) AS tokens,
                            COALESCE(SUM(latency_ms_total), 0) AS latency_total
                     FROM usage_summaries WHERE day >= ? AND day < ?`;

  const [daily, byProvider, byModel, byKey, current, previous] = await Promise.all([
    all<Record<string, unknown>>(
      db
        .prepare(
          `SELECT day, SUM(requests) AS requests, SUM(successes) AS successes, SUM(failures) AS failures,
                  SUM(prompt_tokens) AS prompt_tokens, SUM(completion_tokens) AS completion_tokens,
                  SUM(total_tokens) AS tokens, SUM(latency_ms_total) AS latency_total
           FROM usage_summaries WHERE day >= ? GROUP BY day ORDER BY day ASC`,
        )
        .bind(since),
    ),
    all<Record<string, unknown>>(
      db
        .prepare(
          `SELECT s.provider_id, p.name AS provider_name,
                  SUM(s.requests) AS requests, SUM(s.successes) AS successes, SUM(s.failures) AS failures,
                  SUM(s.total_tokens) AS tokens, SUM(s.latency_ms_total) AS latency_total
           FROM usage_summaries s LEFT JOIN providers p ON p.id = s.provider_id
           WHERE s.day >= ? AND s.provider_id IS NOT NULL
           GROUP BY s.provider_id ORDER BY requests DESC`,
        )
        .bind(since),
    ),
    // Group on the model that answered. Rows written before resolved-model tracking keep
    // the requested label, so the dashboard flags that instead of pretending they match.
    all<Record<string, unknown>>(
      db
        .prepare(
          `SELECT COALESCE(resolved_model, model) AS model,
                  SUM(CASE WHEN resolved_model IS NULL THEN 1 ELSE 0 END) AS legacy_rows,
                  SUM(requests) AS requests, SUM(failures) AS failures, SUM(total_tokens) AS tokens
           FROM usage_summaries WHERE day >= ? AND COALESCE(resolved_model, model) IS NOT NULL
           GROUP BY COALESCE(resolved_model, model) ORDER BY requests DESC LIMIT 25`,
        )
        .bind(since),
    ),
    all<Record<string, unknown>>(
      db
        .prepare(
          `SELECT s.key_id, k.name, SUM(s.requests) AS requests, SUM(s.total_tokens) AS tokens
           FROM usage_summaries s LEFT JOIN api_keys k ON k.id = s.key_id
           WHERE s.day >= ? AND s.key_id IS NOT NULL GROUP BY s.key_id ORDER BY requests DESC LIMIT 25`,
        )
        .bind(since),
    ),
    first<Record<string, unknown>>(db.prepare(totalsSql).bind(since, new Date(startOfToday + dayMs).toISOString().slice(0, 10))),
    first<Record<string, unknown>>(db.prepare(totalsSql).bind(previousSince, since)),
  ]);

  const shape = (row: Record<string, unknown> | null) => ({
    requests: num(row?.requests),
    successes: num(row?.successes),
    failures: num(row?.failures),
    tokens: num(row?.tokens),
    latencyTotal: num(row?.latency_total),
  });

  return {
    range: { days: window, since },
    daily,
    byProvider,
    byModel,
    byKey,
    current: shape(current),
    previous: shape(previous),
  };
}

/** Weight of the newest sample in the latency average: recent behaviour should move the number. */
const LATENCY_EWMA_ALPHA = 0.3;

export async function upsertHealth(
  db: D1Database,
  input: { providerId: string; accountId: string; ok: boolean; latencyMs: number },
) {
  const ts = now();
  const existing = await first<Record<string, unknown>>(
    db
      .prepare("SELECT * FROM provider_health WHERE provider_id = ? AND account_id = ?")
      .bind(input.providerId, input.accountId),
  );
  const failures = input.ok ? 0 : num(existing?.consecutive_failures) + 1;
  const previousEwma = existing?.latency_ewma_ms == null ? null : num(existing.latency_ewma_ms);
  // Only successful calls say anything about how fast an account is: a fast rejection is not latency.
  const ewma =
    input.ok && input.latencyMs > 0
      ? previousEwma == null
        ? Math.round(input.latencyMs)
        : Math.round(previousEwma * (1 - LATENCY_EWMA_ALPHA) + input.latencyMs * LATENCY_EWMA_ALPHA)
      : previousEwma;
  await db
    .prepare(
      `INSERT INTO provider_health (provider_id, account_id, status, consecutive_failures, last_success_at, last_failure_at, latency_ms, success_count, failure_count, latency_ewma_ms, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(provider_id, account_id) DO UPDATE SET
         status = excluded.status, consecutive_failures = excluded.consecutive_failures,
         last_success_at = COALESCE(excluded.last_success_at, provider_health.last_success_at),
         last_failure_at = COALESCE(excluded.last_failure_at, provider_health.last_failure_at),
         latency_ms = excluded.latency_ms,
         success_count = provider_health.success_count + excluded.success_count,
         failure_count = provider_health.failure_count + excluded.failure_count,
         latency_ewma_ms = COALESCE(excluded.latency_ewma_ms, provider_health.latency_ewma_ms),
         updated_at = excluded.updated_at`,
    )
    .bind(
      input.providerId,
      input.accountId,
      input.ok ? "healthy" : "degraded",
      failures,
      input.ok ? ts : null,
      input.ok ? null : ts,
      Math.round(input.latencyMs),
      input.ok ? 1 : 0,
      input.ok ? 0 : 1,
      ewma,
      ts,
    )
    .run();
}

export async function listHealth(db: D1Database) {
  return all<Record<string, unknown>>(
    db.prepare(
      `SELECT h.*, p.name AS provider_name FROM provider_health h
       LEFT JOIN providers p ON p.id = h.provider_id ORDER BY h.updated_at DESC LIMIT 200`,
    ),
  );
}

export function auditRetentionDays(value: unknown): number {
  const days = Math.trunc(Number(value));
  if (!Number.isFinite(days) || days < 1) return AUDIT_RETENTION_DAYS;
  return Math.min(days, AUDIT_RETENTION_MAX_DAYS);
}

export async function pruneTelemetry(
  db: D1Database,
  usageDays: number,
  logDays: number,
  auditDays: number = AUDIT_RETENTION_DAYS,
) {
  const usageCutoff = new Date(Date.now() - usageDays * 864e5).toISOString();
  const logCutoff = new Date(Date.now() - logDays * 864e5).toISOString();
  const auditCutoff = new Date(Date.now() - auditRetentionDays(auditDays) * 864e5).toISOString();
  await db.prepare("DELETE FROM usage_records WHERE created_at < ?").bind(usageCutoff).run();
  await db.prepare("DELETE FROM request_logs WHERE ts < ?").bind(logCutoff).run();
  await db.prepare("DELETE FROM audit_logs WHERE ts < ?").bind(auditCutoff).run();
}

export async function exportBundle(db: D1Database) {
  const tables = [
    "admin",
    "api_keys",
    "api_key_policies",
    "providers",
    "provider_accounts",
    "models",
    "model_aliases",
    "combos",
    "combo_candidates",
    "routing_policies",
    "system_settings",
  ];
  const out: Record<string, unknown[]> = {};
  for (const table of tables) {
    out[table] = await all(db.prepare(`SELECT * FROM ${table}`));
  }
  return { exportedAt: now(), version: 1, tables: out };
}
