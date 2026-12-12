import type { ComboRecord, FreeConfidence, ModelRecord, ProviderRecord } from "@glitchroute/core";
import { normalizeModelMode } from "@glitchroute/core";
import { normalizeStrategy, type ModelCapabilities as Caps } from "@glitchroute/shared";
import { all, bool, first, jsonParse, now, num, uuid } from "./db";

export interface ModelRow {
  id: string;
  provider_id: string;
  model_id: string;
  display_name: string;
  capabilities: string;
  context_tokens: number;
  input_cost_per_mtok: number;
  output_cost_per_mtok: number;
  enabled: number;
  source: string;
  created_at: string;
  updated_at: string;
  free_tier: number | null;
  free_confidence: string | null;
  free_reason: string | null;
  free_source: string | null;
  free_checked_at: string | null;
  pricing_known: number | null;
}

const EMPTY_CAPS: Caps = {
  chat: false,
  streaming: false,
  tools: false,
  structuredOutput: false,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
};

export function modelCaps(row: ModelRow): Caps {
  return { ...EMPTY_CAPS, ...jsonParse<Partial<Caps>>(row.capabilities, {}) };
}

export async function listModels(db: D1Database, providerId?: string): Promise<ModelRow[]> {
  if (providerId) {
    return all<ModelRow>(
      db.prepare("SELECT * FROM models WHERE provider_id = ? ORDER BY model_id ASC").bind(providerId),
    );
  }
  return all<ModelRow>(db.prepare("SELECT * FROM models ORDER BY provider_id ASC, model_id ASC"));
}

export async function getModel(db: D1Database, id: string) {
  return first<ModelRow>(db.prepare("SELECT * FROM models WHERE id = ?").bind(id));
}

export async function upsertModel(
  db: D1Database,
  input: {
    providerId: string;
    modelId: string;
    displayName?: string;
    capabilities?: Partial<Caps>;
    contextTokens?: number;
    inputCostPerMTok?: number;
    outputCostPerMTok?: number;
    enabled?: boolean;
    source?: string;
    freeTier?: boolean | null;
    freeConfidence?: string;
    freeReason?: string | null;
    freeSource?: string | null;
    pricingKnown?: boolean;
  },
) {
  const existing = await first<ModelRow>(
    db
      .prepare("SELECT * FROM models WHERE provider_id = ? AND model_id = ?")
      .bind(input.providerId, input.modelId),
  );
  const ts = now();
  if (existing) {
    const caps = { ...modelCaps(existing), ...(input.capabilities ?? {}) };
    await db
      .prepare(
        `UPDATE models SET display_name = ?, capabilities = ?, context_tokens = ?, input_cost_per_mtok = ?,
          output_cost_per_mtok = ?, enabled = ?, updated_at = ? WHERE id = ?`,
      )
      .bind(
        input.displayName ?? existing.display_name,
        JSON.stringify(caps),
        input.contextTokens ?? existing.context_tokens,
        input.inputCostPerMTok ?? existing.input_cost_per_mtok,
        input.outputCostPerMTok ?? existing.output_cost_per_mtok,
        input.enabled === undefined ? existing.enabled : input.enabled ? 1 : 0,
        ts,
        existing.id,
      )
      .run();
    await db
      .prepare(
        "INSERT INTO model_capabilities (model_id, capabilities, updated_at) VALUES (?, ?, ?) ON CONFLICT(model_id) DO UPDATE SET capabilities = excluded.capabilities, updated_at = excluded.updated_at",
      )
      .bind(existing.id, JSON.stringify(caps), ts)
      .run();
    return existing.id;
  }
  const id = uuid();
  const caps = { ...EMPTY_CAPS, chat: true, streaming: true, tools: true, ...(input.capabilities ?? {}) };
  await db
    .prepare(
      `INSERT INTO models (id, provider_id, model_id, display_name, capabilities, context_tokens, input_cost_per_mtok, output_cost_per_mtok, enabled, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.providerId,
      input.modelId,
      input.displayName ?? input.modelId,
      JSON.stringify(caps),
      input.contextTokens ?? 8192,
      input.inputCostPerMTok ?? 0,
      input.outputCostPerMTok ?? 0,
      input.enabled === false ? 0 : 1,
      input.source ?? "manual",
      ts,
      ts,
    )
    .run();
  await db
    .prepare("INSERT INTO model_capabilities (model_id, capabilities, updated_at) VALUES (?, ?, ?)")
    .bind(id, JSON.stringify(caps), ts)
    .run();
  return id;
}

/**
 * Discovery writes hundreds of rows in one request, so each statement is queued and flushed
 * with db.batch() instead of three round-trips per model (the Worker subrequest limit is 1000).
 */
export async function bulkUpsertModels(
  db: D1Database,
  providerId: string,
  models: Array<{
    modelId: string;
    displayName?: string;
    contextTokens?: number;
    inputCostPerMTok?: number;
    outputCostPerMTok?: number;
    source?: string;
  }>,
): Promise<{ added: number }> {
  const existing = await db
    .prepare("SELECT id, model_id FROM models WHERE provider_id = ?")
    .bind(providerId)
    .all<{ id: string; model_id: string }>();
  const byModelId = new Map((existing.results ?? []).map((row) => [row.model_id, row.id]));
  const ts = now();
  const statements: D1PreparedStatement[] = [];
  let added = 0;
  for (const model of models) {
    const current = byModelId.get(model.modelId);
    if (current) {
      statements.push(
        db
          .prepare(
            `UPDATE models SET display_name = COALESCE(?, display_name), context_tokens = COALESCE(?, context_tokens),
               input_cost_per_mtok = COALESCE(?, input_cost_per_mtok), output_cost_per_mtok = COALESCE(?, output_cost_per_mtok),
               updated_at = ? WHERE id = ?`,
          )
          .bind(
            model.displayName ?? null,
            model.contextTokens ?? null,
            model.inputCostPerMTok ?? null,
            model.outputCostPerMTok ?? null,
            ts,
            current,
          ),
      );
      continue;
    }
    added += 1;
    const id = uuid();
    const caps = { ...EMPTY_CAPS, chat: true, streaming: true, tools: true };
    statements.push(
      db
        .prepare(
          `INSERT INTO models (id, provider_id, model_id, display_name, capabilities, context_tokens, input_cost_per_mtok, output_cost_per_mtok, enabled, source, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(
          id,
          providerId,
          model.modelId,
          model.displayName ?? model.modelId,
          JSON.stringify(caps),
          model.contextTokens ?? 8192,
          model.inputCostPerMTok ?? 0,
          model.outputCostPerMTok ?? 0,
          model.source ?? "discovered",
          ts,
          ts,
        ),
    );
    statements.push(
      db
        .prepare("INSERT INTO model_capabilities (model_id, capabilities, updated_at) VALUES (?, ?, ?)")
        .bind(id, JSON.stringify(caps), ts),
    );
  }
  for (let index = 0; index < statements.length; index += 40) {
    await db.batch(statements.slice(index, index + 40));
  }
  return { added };
}

export async function setModelFreeTier(
  db: D1Database,
  id: string,
  input: {
    freeTier: boolean | null;
    confidence: FreeConfidence;
    reason: string;
    source: string;
    pricingKnown?: boolean;
  },
) {
  await db
    .prepare(
      `UPDATE models SET free_tier = ?, free_confidence = ?, free_reason = ?, free_source = ?,
        free_checked_at = ?, pricing_known = COALESCE(?, pricing_known), updated_at = ? WHERE id = ?`,
    )
    .bind(
      input.freeTier === null ? null : input.freeTier ? 1 : 0,
      input.confidence,
      input.reason,
      input.source,
      now(),
      input.pricingKnown === undefined ? null : input.pricingKnown ? 1 : 0,
      now(),
      id,
    )
    .run();
}

export async function updateModel(
  db: D1Database,
  id: string,
  patch: Partial<{
    displayName: string;
    enabled: boolean;
    contextTokens: number;
    inputCostPerMTok: number;
    outputCostPerMTok: number;
    capabilities: Partial<Caps>;
  }>,
) {
  const current = await getModel(db, id);
  if (!current) return false;
  const caps = { ...modelCaps(current), ...(patch.capabilities ?? {}) };
  await db
    .prepare(
      `UPDATE models SET display_name = ?, enabled = ?, context_tokens = ?, input_cost_per_mtok = ?,
        output_cost_per_mtok = ?, capabilities = ?, updated_at = ? WHERE id = ?`,
    )
    .bind(
      patch.displayName ?? current.display_name,
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      patch.contextTokens ?? current.context_tokens,
      patch.inputCostPerMTok ?? current.input_cost_per_mtok,
      patch.outputCostPerMTok ?? current.output_cost_per_mtok,
      JSON.stringify(caps),
      now(),
      id,
    )
    .run();
  await db
    .prepare(
      "INSERT INTO model_capabilities (model_id, capabilities, updated_at) VALUES (?, ?, ?) ON CONFLICT(model_id) DO UPDATE SET capabilities = excluded.capabilities, updated_at = excluded.updated_at",
    )
    .bind(id, JSON.stringify(caps), now())
    .run();
  return true;
}

export async function deleteModel(db: D1Database, id: string) {
  await db.prepare("DELETE FROM models WHERE id = ?").bind(id).run();
}

export async function listAliases(db: D1Database) {
  return all<{
    id: string;
    alias: string;
    target_model: string;
    provider_id: string | null;
    created_at: string;
  }>(db.prepare("SELECT * FROM model_aliases ORDER BY alias ASC"));
}

export async function upsertAlias(
  db: D1Database,
  alias: string,
  targetModel: string,
  providerId?: string | null,
) {
  await db
    .prepare(
      `INSERT INTO model_aliases (id, alias, target_model, provider_id, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(alias) DO UPDATE SET target_model = excluded.target_model, provider_id = excluded.provider_id`,
    )
    .bind(uuid(), alias, targetModel, providerId ?? null, now())
    .run();
}

export async function deleteAlias(db: D1Database, alias: string) {
  await db.prepare("DELETE FROM model_aliases WHERE alias = ?").bind(alias).run();
}

export interface ComboRow {
  id: string;
  name: string;
  strategy: string;
  enabled: number;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export async function listCombos(db: D1Database): Promise<ComboRecord[]> {
  const combos = await all<ComboRow>(db.prepare("SELECT * FROM combos ORDER BY name ASC"));
  if (combos.length === 0) return [];
  const candidates = await all<{
    combo_id: string;
    provider_id: string | null;
    model: string;
    weight: number;
    position: number;
  }>(
    db.prepare(
      "SELECT combo_id, provider_id, model, weight, position FROM combo_candidates ORDER BY position ASC",
    ),
  );
  return combos.map((c) => ({
    id: c.id,
    name: c.name,
    strategy: c.strategy,
    enabled: bool(c.enabled),
    candidates: candidates
      .filter((candidate) => candidate.combo_id === c.id)
      .map((candidate) => ({
        providerId: candidate.provider_id,
        model: candidate.model,
        weight: num(candidate.weight, 1),
        position: num(candidate.position),
      })),
  }));
}

export async function getComboRow(db: D1Database, id: string) {
  return first<ComboRow>(db.prepare("SELECT * FROM combos WHERE id = ?").bind(id));
}

export async function createCombo(
  db: D1Database,
  input: {
    name: string;
    strategy: string;
    enabled?: boolean;
    description?: string | null;
    candidates: Array<{ providerId?: string | null; model: string; weight?: number }>;
  },
) {
  const id = uuid();
  const ts = now();
  await db
    .prepare(
      "INSERT INTO combos (id, name, strategy, enabled, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      id,
      input.name,
      normalizeStrategy(input.strategy),
      input.enabled === false ? 0 : 1,
      input.description ?? null,
      ts,
      ts,
    )
    .run();
  await replaceComboCandidates(db, id, input.candidates);
  return id;
}

export async function replaceComboCandidates(
  db: D1Database,
  comboId: string,
  candidates: Array<{ providerId?: string | null; model: string; weight?: number }>,
) {
  await db.prepare("DELETE FROM combo_candidates WHERE combo_id = ?").bind(comboId).run();
  for (const [position, candidate] of candidates.entries()) {
    await db
      .prepare(
        "INSERT INTO combo_candidates (id, combo_id, provider_id, model, weight, position) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .bind(uuid(), comboId, candidate.providerId ?? null, candidate.model, candidate.weight ?? 1, position)
      .run();
  }
}

export async function updateCombo(
  db: D1Database,
  id: string,
  patch: { name?: string; strategy?: string; enabled?: boolean; description?: string | null },
) {
  const current = await getComboRow(db, id);
  if (!current) return false;
  await db
    .prepare("UPDATE combos SET name = ?, strategy = ?, enabled = ?, description = ?, updated_at = ? WHERE id = ?")
    .bind(
      patch.name ?? current.name,
      patch.strategy ? normalizeStrategy(patch.strategy) : current.strategy,
      patch.enabled === undefined ? current.enabled : patch.enabled ? 1 : 0,
      patch.description === undefined ? current.description : patch.description,
      now(),
      id,
    )
    .run();
  return true;
}

export async function deleteCombo(db: D1Database, id: string) {
  await db.prepare("DELETE FROM combos WHERE id = ?").bind(id).run();
}

export async function listRoutingPolicies(db: D1Database) {
  return all<{
    id: string;
    scope: string;
    target: string;
    strategy: string;
    settings: string | null;
    enabled: number;
    created_at: string;
    updated_at: string;
  }>(db.prepare("SELECT * FROM routing_policies ORDER BY scope ASC, target ASC"));
}

export async function upsertRoutingPolicy(
  db: D1Database,
  input: {
    scope: "global" | "model" | "provider";
    target: string;
    strategy: string;
    settings?: unknown;
    enabled?: boolean;
  },
) {
  const ts = now();
  await db
    .prepare(
      `INSERT INTO routing_policies (id, scope, target, strategy, settings, enabled, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(scope, target) DO UPDATE SET strategy = excluded.strategy, settings = excluded.settings,
         enabled = excluded.enabled, updated_at = excluded.updated_at`,
    )
    .bind(
      uuid(),
      input.scope,
      input.target,
      normalizeStrategy(input.strategy),
      input.settings === undefined ? null : JSON.stringify(input.settings),
      input.enabled === false ? 0 : 1,
      ts,
      ts,
    )
    .run();
}

export async function deleteRoutingPolicy(db: D1Database, id: string) {
  await db.prepare("DELETE FROM routing_policies WHERE id = ?").bind(id).run();
}

/** Shapes DB rows into the routing engine's input contract. */
export async function loadRoutingInput(db: D1Database) {
  const [providers, models, accounts, combos, health, blockedModels] = await Promise.all([
    all<Record<string, unknown>>(db.prepare("SELECT * FROM providers")),
    listModels(db),
    all<Record<string, unknown>>(db.prepare("SELECT * FROM provider_accounts")),
    listCombos(db),
    all<Record<string, unknown>>(
      db.prepare(
        "SELECT provider_id, account_id, success_count, failure_count, latency_ewma_ms, consecutive_failures FROM provider_health",
      ),
    ),
    all<Record<string, unknown>>(
      db.prepare(
        "SELECT provider_id, account_id, model_id, blocked_until FROM model_health WHERE blocked_until IS NOT NULL AND blocked_until > ?",
      ).bind(Date.now()),
    ),
  ]);
  const blockedByModel = new Map(
    blockedModels.map((row) => [
      `${row.provider_id}:${row.account_id}:${row.model_id}`,
      num(row.blocked_until),
    ]),
  );
  const healthByAccount = new Map(
    health.map((row) => [
      `${row.provider_id}:${row.account_id}`,
      {
        success: num(row.success_count),
        failure: num(row.failure_count),
        latencyEwma: row.latency_ewma_ms == null ? null : num(row.latency_ewma_ms),
        consecutiveFailures: num(row.consecutive_failures),
      },
    ]),
  );
  const providerRecords: ProviderRecord[] = providers.map((p) => ({
    id: String(p.id),
    name: String(p.name),
    baseUrl: String(p.base_url),
    protocol: p.protocol as ProviderRecord["protocol"],
    enabled: bool(p.enabled),
    priority: num(p.priority, 100),
    timeoutMs: num(p.timeout_ms, 120000),
  }));
  const modelRecords: ModelRecord[] = models.map((m) => ({
    id: m.id,
    providerId: m.provider_id,
    modelId: m.model_id,
    displayName: m.display_name,
    capabilities: modelCaps(m),
    contextTokens: num(m.context_tokens, 8192),
    inputCostPerMTok: num(m.input_cost_per_mtok),
    outputCostPerMTok: num(m.output_cost_per_mtok),
    enabled: bool(m.enabled),
    freeTier: m.free_tier == null ? null : bool(m.free_tier),
    freeConfidence: (m.free_confidence ?? "unknown") as FreeConfidence,
    pricingKnown: m.pricing_known !== 0,
  }));
  const accountRecords = accounts.map((a) => {
    const observed = healthByAccount.get(`${a.provider_id}:${a.id}`);
    const samples = observed ? observed.success + observed.failure : 0;
    return {
    id: String(a.id),
    providerId: String(a.provider_id),
    label: String(a.label),
    enabled: bool(a.enabled),
    priority: num(a.priority, 100),
    weight: num(a.weight, 1),
    authKind: a.auth_kind as "api_key" | "oauth" | "none",
    credentialId: (a.credential_id as string | null) ?? null,
    quotaTotal: a.quota_total == null ? null : num(a.quota_total),
    quotaUsed: a.quota_used == null ? null : num(a.quota_used),
    quotaResetAt: (a.quota_reset_at as string | null) ?? null,
    lastUsedAt: (a.last_used_at as string | null) ?? null,
    consecutiveUseCount: num(a.consecutive_use_count),
    backoffLevel: num(a.backoff_level),
    healthy: bool(a.healthy),
    cooldownUntil: a.cooldown_until == null ? null : num(a.cooldown_until),
    latencyMs: a.latency_ms == null ? null : num(a.latency_ms),
    cacheHitRate: a.cache_hit_rate == null ? null : num(a.cache_hit_rate),
    successRate: observed && samples > 0 ? observed.success / samples : null,
    samples,
    consecutiveFailures: observed?.consecutiveFailures ?? 0,
    latencyEwmaMs: observed?.latencyEwma ?? null,
    modelPolicy: {
      mode: normalizeModelMode(a.model_mode),
      include: jsonParse<string[]>(a.model_include as string | null, []),
      exclude: jsonParse<string[]>(a.model_exclude as string | null, []),
      selected: jsonParse<string[]>(a.models_selected as string | null, []),
    },
    };
  });
  return {
    providers: providerRecords,
    models: modelRecords,
    accounts: accountRecords,
    combos,
    blockedModels: blockedByModel,
  };
}
