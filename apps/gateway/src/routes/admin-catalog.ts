import {
  AUDIT_RETENTION_MAX_DAYS,
  CAPABILITY_LABELS,
  GatewayError,
  ROUTING_PROFILES,
  ROUTING_STRATEGIES,
  asObject,
  normalizeStrategy,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
} from "@glitchroute/shared";
import {
  createCombo,
  deleteAlias,
  deleteCombo,
  deleteModel,
  deleteRoutingPolicy,
  getComboRow,
  listAliases,
  listCombos,
  listModels,
  listRoutingPolicies,
  recordAudit,
  replaceComboCandidates,
  setModelFreeTier,
  updateCombo,
  updateModel,
  upsertAlias,
  upsertModel,
  upsertRoutingPolicy,
  allSettings,
  auditRetentionDays,
  setSetting,
} from "@glitchroute/storage";
import { selectCandidate, validateCombo } from "@glitchroute/core";
import { planRoute } from "../execution/executor";
import { loadRoutingInput } from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import { reclassifyModels } from "../services/eligibility";

function readCapabilities(raw: unknown): Record<string, boolean> | undefined {
  if (raw === undefined) return undefined;
  const obj = asObject(raw, "capabilities");
  const caps: Record<string, boolean> = {};
  for (const key of CAPABILITY_LABELS) {
    if (typeof obj[key] === "boolean") caps[key] = obj[key] as boolean;
  }
  return caps;
}

function idFromPath(path: string, prefix: string, suffix = ""): string | null {
  const match = new RegExp(`^${prefix}/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

export async function handleCatalogRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/models" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const models = await listModels(env.DB);
    return json({
      models: models.map((m) => ({
        id: m.id,
        providerId: m.provider_id,
        modelId: m.model_id,
        displayName: m.display_name,
        capabilities: JSON.parse(m.capabilities),
        contextTokens: m.context_tokens,
        inputCostPerMTok: m.input_cost_per_mtok,
        outputCostPerMTok: m.output_cost_per_mtok,
        enabled: m.enabled === 1,
        source: m.source,
        freeTier: m.free_tier == null ? null : m.free_tier === 1,
        freeConfidence: m.free_confidence ?? "unknown",
        freeReason: m.free_reason,
        freeSource: m.free_source,
        freeCheckedAt: m.free_checked_at,
        pricingKnown: m.pricing_known === 1,
      })),
    });
  }

  if (path === "/admin/api/models" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const id = await upsertModel(env.DB, {
      providerId: requireString(body.providerId, "providerId"),
      modelId: requireString(body.modelId, "modelId", { max: 200 }),
      displayName: optionalString(body.displayName, "displayName") ?? undefined,
      contextTokens: optionalNumber(body.contextTokens, "contextTokens", 1) ?? undefined,
      inputCostPerMTok: optionalNumber(body.inputCostPerMTok, "inputCostPerMTok", 0) ?? undefined,
      outputCostPerMTok: optionalNumber(body.outputCostPerMTok, "outputCostPerMTok", 0) ?? undefined,
      capabilities: readCapabilities(body.capabilities),
    });
    await recordAudit(env.DB, { actor: admin.email, action: "model.upserted", target: String(body.modelId) });
    return json({ ok: true, id }, 201);
  }

  const modelId = idFromPath(path, "/admin/api/models");
  if (modelId && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const ok = await updateModel(env.DB, modelId, {
      displayName: optionalString(body.displayName, "displayName"),
      enabled: optionalBoolean(body.enabled, "enabled"),
      contextTokens: optionalNumber(body.contextTokens, "contextTokens", 1),
      inputCostPerMTok: optionalNumber(body.inputCostPerMTok, "inputCostPerMTok", 0),
      outputCostPerMTok: optionalNumber(body.outputCostPerMTok, "outputCostPerMTok", 0),
      capabilities: readCapabilities(body.capabilities),
    });
    if (!ok) throw GatewayError.notFound("Model not found");
    if (body.freeTier !== undefined) {
      if (body.freeTier !== null && typeof body.freeTier !== "boolean") {
        throw GatewayError.badRequest('"freeTier" must be true, false or null');
      }
      const reason =
        optionalString(body.freeReason, "freeReason") ??
        (body.freeTier === null ? "Cleared by an administrator" : "Set by an administrator");
      await setModelFreeTier(env.DB, modelId, {
        freeTier: body.freeTier as boolean | null,
        confidence: "manual",
        reason,
        source: "manual",
      });
    }
    await recordAudit(env.DB, { actor: admin.email, action: "model.updated", target: modelId });
    return json({ ok: true });
  }

  if (path === "/admin/api/models/reclassify" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const result = await reclassifyModels(env);
    await recordAudit(env.DB, { actor: admin.email, action: "models.reclassified", detail: result });
    return json({ ok: true, ...result });
  }

  if (modelId && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteModel(env.DB, modelId);
    await recordAudit(env.DB, { actor: admin.email, action: "model.deleted", target: modelId });
    return json({ ok: true });
  }

  if (path === "/admin/api/aliases" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const aliases = await listAliases(env.DB);
    return json({
      aliases: aliases.map((a) => ({
        id: a.id,
        alias: a.alias,
        targetModel: a.target_model,
        providerId: a.provider_id,
      })),
      builtInAliases: ["auto", "auto/fast", "auto/cheap", "auto/coding", "auto/smart", "auto/lkgp", "auto/subscription", "auto/thrifty", "auto/offline", "auto/chaos"],
    });
  }

  if (path === "/admin/api/aliases" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const alias = requireString(body.alias, "alias", { max: 120 });
    const targetModel = requireString(body.targetModel, "targetModel", { max: 200 });
    await upsertAlias(env.DB, alias, targetModel, optionalString(body.providerId, "providerId") ?? null);
    await recordAudit(env.DB, { actor: admin.email, action: "alias.upserted", target: alias });
    return json({ ok: true }, 201);
  }

  const aliasName = idFromPath(path, "/admin/api/aliases");
  if (aliasName && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteAlias(env.DB, decodeURIComponent(aliasName));
    await recordAudit(env.DB, { actor: admin.email, action: "alias.deleted", target: aliasName });
    return json({ ok: true });
  }

  if (path === "/admin/api/combos" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const combos = await listCombos(env.DB);
    const rows = await env.DB.prepare("SELECT * FROM combos").all<Record<string, unknown>>();
    const byId = new Map(rows.results.map((r) => [String(r.id), r]));
    return json({
      combos: combos.map((combo) => ({
        ...combo,
        description: byId.get(combo.id)?.description ?? null,
      })),
      strategies: ROUTING_STRATEGIES,
    });
  }

  if (path === "/admin/api/combos" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const name = requireString(body.name, "name", { max: 120 });
    const candidates = Array.isArray(body.candidates)
      ? body.candidates.map((raw) => {
          const entry = asObject(raw, "combo candidate");
          return {
            model: requireString(entry.model, "candidate.model", { max: 200 }),
            providerId: optionalString(entry.providerId, "candidate.providerId") ?? null,
            weight: optionalNumber(entry.weight, "candidate.weight", 1, 1000) ?? 1,
          };
        })
      : [];
    const existing = await listCombos(env.DB);
    const problems = validateCombo(
      { id: "new", name, strategy: String(body.strategy ?? "priority"), enabled: true, candidates: candidates.map((c, i) => ({ ...c, position: i })) },
      existing,
    );
    if (problems.length > 0) throw GatewayError.badRequest(problems.join("; "));
    const id = await createCombo(env.DB, {
      name,
      strategy: optionalString(body.strategy, "strategy") ?? "priority",
      enabled: optionalBoolean(body.enabled, "enabled") ?? true,
      description: optionalString(body.description, "description") ?? null,
      candidates,
    });
    await recordAudit(env.DB, { actor: admin.email, action: "combo.created", target: name });
    return json({ ok: true, id }, 201);
  }

  const comboId = idFromPath(path, "/admin/api/combos");
  if (comboId && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const ok = await updateCombo(env.DB, comboId, {
      name: optionalString(body.name, "name"),
      strategy: optionalString(body.strategy, "strategy"),
      enabled: optionalBoolean(body.enabled, "enabled"),
      description: optionalString(body.description, "description") ?? null,
    });
    if (!ok) throw GatewayError.notFound("Combo not found");
    if (Array.isArray(body.candidates)) {
      await replaceComboCandidates(
        env.DB,
        comboId,
        body.candidates.map((raw) => {
          const entry = asObject(raw, "combo candidate");
          return {
            model: requireString(entry.model, "candidate.model", { max: 200 }),
            providerId: optionalString(entry.providerId, "candidate.providerId") ?? null,
            weight: optionalNumber(entry.weight, "candidate.weight", 1, 1000) ?? 1,
          };
        }),
      );
    }
    await recordAudit(env.DB, { actor: admin.email, action: "combo.updated", target: comboId });
    return json({ ok: true });
  }

  if (comboId && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteCombo(env.DB, comboId);
    await recordAudit(env.DB, { actor: admin.email, action: "combo.deleted", target: comboId });
    return json({ ok: true });
  }

  const testComboId = idFromPath(path, "/admin/api/combos", "/test");
  if (testComboId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const comboRow = await getComboRow(env.DB, testComboId);
    if (!comboRow) throw GatewayError.notFound("Combo not found");
    const combos = await listCombos(env.DB);
    const combo = combos.find((c) => c.id === testComboId);
    if (!combo) throw GatewayError.notFound("Combo not found");
    const models = await listModels(env.DB);
    const resolution = combo.candidates.map((candidate) => {
      const matches = models.filter((m) => m.model_id === candidate.model && m.enabled);
      return {
        model: candidate.model,
        providerId: candidate.providerId,
        weight: candidate.weight,
        resolvedProviders: matches.map((m) => m.provider_id),
        resolvable: matches.length > 0,
      };
    });
    return json({
      combo: { name: combo.name, strategy: combo.strategy },
      resolution,
      valid: resolution.every((entry) => entry.resolvable),
    });
  }

  if (path === "/admin/api/routing/preview" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const model = (ctx.url.searchParams.get("model") ?? "").trim() || "auto";
    const tokens = Math.max(1, Number(ctx.url.searchParams.get("tokens") ?? 1000) || 1000);
    const route = await planRoute(env, model);
    const snapshot = await loadRoutingInput(env.DB);
    const providerNames = new Map(snapshot.providers.map((p) => [p.id, p.name]));
    const accountLabels = new Map(snapshot.accounts.map((a) => [a.id, a.label]));
    const excluded: string[] = [];
    const counters: Record<string, number> = {};
    const picks: Array<Record<string, unknown>> = [];
    for (let step = 0; step < Math.min(5, route.candidates.length); step++) {
      const selection = selectCandidate(route.candidates, {
        strategy: route.strategy,
        requestedModel: model,
        stream: false,
        requirements: { minContextTokens: tokens },
        random: () => 0.5,
        counters,
        excluded,
        estimatedPromptTokens: tokens,
      });
      if (!selection.candidate) {
        // Only the first failure is informative: later rounds exclude accounts the preview has
        // already shown, so their reasons describe the preview loop rather than the route.
        if (picks.length === 0) picks.push({ reason: selection.reason });
        break;
      }
      const candidate = selection.candidate;
      excluded.push(candidate.accountId);
      picks.push({
        provider: providerNames.get(candidate.providerId) ?? candidate.providerId,
        account: accountLabels.get(candidate.accountId) ?? candidate.accountId,
        model: candidate.upstreamModel,
        alias: candidate.model,
        priority: candidate.priority,
        weight: candidate.weight,
        latencyMs: candidate.latencyMs,
        healthy: candidate.healthy,
      });
    }
    return json({
      requested: model,
      kind: route.kind,
      strategy: route.strategy,
      label: route.label,
      aliasNote: route.aliasNote ?? null,
      candidates: route.candidates.length,
      eligible: route.candidates.filter((c) => c.healthy && (c.contextTokens >= tokens)).length,
      picks,
    });
  }

  if (path === "/admin/api/routing" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const policies = await listRoutingPolicies(env.DB);
    const settings = await allSettings(env.DB);
    return json({
      strategies: ROUTING_STRATEGIES,
      profiles: ROUTING_PROFILES,
      defaultStrategy: normalizeStrategy(settings["routing.default_strategy"] ?? "auto"),
      policies: policies.map((p) => ({
        id: p.id,
        scope: p.scope,
        target: p.target,
        strategy: p.strategy,
        enabled: p.enabled === 1,
        settings: p.settings ? JSON.parse(p.settings) : null,
      })),
    });
  }

  if (path === "/admin/api/routing" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const scope = requireString(body.scope, "scope", { max: 20 }) as "global" | "model" | "provider";
    if (!["global", "model", "provider"].includes(scope)) {
      throw GatewayError.badRequest('"scope" must be global, model or provider');
    }
    const target = optionalString(body.target, "target") ?? "*";
    const strategy = requireString(body.strategy, "strategy", { max: 40 });
    await upsertRoutingPolicy(env.DB, {
      scope,
      target,
      strategy,
      settings: body.settings,
      enabled: optionalBoolean(body.enabled, "enabled") ?? true,
    });
    if (scope === "global") await setSetting(env.DB, "routing.default_strategy", normalizeStrategy(strategy));
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "routing.policy_saved",
      target: `${scope}:${target}`,
      detail: { strategy },
    });
    return json({ ok: true });
  }

  const policyId = idFromPath(path, "/admin/api/routing");
  if (policyId && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteRoutingPolicy(env.DB, policyId);
    await recordAudit(env.DB, { actor: admin.email, action: "routing.policy_deleted", target: policyId });
    return json({ ok: true });
  }

  if (path === "/admin/api/settings" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const settings = await allSettings(env.DB);
    return json({
      settings: {
        defaultStrategy: normalizeStrategy(settings["routing.default_strategy"] ?? "auto"),
        usageRetentionDays: Number(settings["retention.usage_days"] ?? 30),
        logRetentionDays: Number(settings["retention.log_days"] ?? 14),
        auditRetentionDays: auditRetentionDays(settings["retention.audit_days"]),
        publicBaseUrl: settings["gateway.public_base_url"] ?? null,
        cacheEnabled: settings["cache.enabled"] !== "false",
        cacheTtlSeconds: Number(settings["cache.ttl_seconds"] ?? 900),
        guardrailMode: settings["guardrails.mode"] ?? "off",
        dailyBudgetUsd: Number(settings["budget.daily_usd"] ?? 0),
        budgetHardStop: settings["budget.hard_stop"] === "true",
        budgetAlertWebhook: settings["budget.alert_webhook"] ?? null,
        probesEnabled: settings["health.probes_enabled"] !== "false",
        semanticRouting: settings["routing.semantic"] !== "false",
        failoverMaxAttempts: Number(settings["routing.max_attempts"] ?? 0),
        failoverDeadlineMs: Number(settings["routing.failover_deadline_ms"] ?? 20_000),
        failoverBackoffMs: Number(settings["routing.retry_backoff_ms"] ?? 500),
      },
      system: {
        environment: env.ENVIRONMENT ?? "production",
        encryptionConfigured: Boolean(env.ENCRYPTION_KEY),
        bootstrapEnabled: Boolean(env.BOOTSTRAP_TOKEN),
        oauthConfigured: Boolean(env.GOOGLE_OAUTH_CLIENT_ID),
        runtime: "cloudflare-workers",
        database: "cloudflare-d1",
        cache: "cloudflare-kv",
        coordination: "cloudflare-durable-objects",
      },
    });
  }

  if (path === "/admin/api/settings" && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const updates: Record<string, string> = {};
    if (body.defaultStrategy !== undefined) {
      updates["routing.default_strategy"] = normalizeStrategy(body.defaultStrategy);
    }
    const usageDays = optionalNumber(body.usageRetentionDays, "usageRetentionDays", 1, 3650);
    if (usageDays !== undefined) updates["retention.usage_days"] = String(usageDays);
    const logDays = optionalNumber(body.logRetentionDays, "logRetentionDays", 1, 3650);
    if (logDays !== undefined) updates["retention.log_days"] = String(logDays);
    const auditDays = optionalNumber(
      body.auditRetentionDays,
      "auditRetentionDays",
      1,
      AUDIT_RETENTION_MAX_DAYS,
    );
    if (auditDays !== undefined) updates["retention.audit_days"] = String(auditDays);
    const publicBaseUrl = optionalString(body.publicBaseUrl, "publicBaseUrl");
    if (publicBaseUrl !== undefined) updates["gateway.public_base_url"] = publicBaseUrl;
    if (body.cacheEnabled !== undefined) updates["cache.enabled"] = body.cacheEnabled ? "true" : "false";
    const cacheTtl = optionalNumber(body.cacheTtlSeconds, "cacheTtlSeconds", 30, 86_400);
    if (cacheTtl !== undefined) updates["cache.ttl_seconds"] = String(cacheTtl);
    const guardrailMode = optionalString(body.guardrailMode, "guardrailMode");
    if (guardrailMode !== undefined) {
      if (!["off", "redact", "block"].includes(guardrailMode)) {
        throw GatewayError.badRequest('"guardrailMode" must be off, redact or block');
      }
      updates["guardrails.mode"] = guardrailMode;
    }
    const dailyBudget = optionalNumber(body.dailyBudgetUsd, "dailyBudgetUsd", 0, 1_000_000);
    if (dailyBudget !== undefined) updates["budget.daily_usd"] = String(dailyBudget);
    if (body.budgetHardStop !== undefined) {
      updates["budget.hard_stop"] = body.budgetHardStop ? "true" : "false";
    }
    const webhook = optionalString(body.budgetAlertWebhook, "budgetAlertWebhook", 500);
    if (webhook !== undefined) {
      if (webhook && !/^https:\/\//i.test(webhook)) {
        throw GatewayError.badRequest('"budgetAlertWebhook" must be an https URL');
      }
      updates["budget.alert_webhook"] = webhook;
    }
    if (body.probesEnabled !== undefined) {
      updates["health.probes_enabled"] = body.probesEnabled ? "true" : "false";
    }
    if (body.semanticRouting !== undefined) {
      updates["routing.semantic"] = body.semanticRouting ? "true" : "false";
    }
    const maxAttempts = optionalNumber(body.failoverMaxAttempts, "failoverMaxAttempts", 0, 32);
    if (maxAttempts !== undefined) updates["routing.max_attempts"] = String(maxAttempts);
    const failoverDeadline = optionalNumber(body.failoverDeadlineMs, "failoverDeadlineMs", 1_000, 120_000);
    if (failoverDeadline !== undefined) updates["routing.failover_deadline_ms"] = String(failoverDeadline);
    const failoverBackoff = optionalNumber(body.failoverBackoffMs, "failoverBackoffMs", 0, 5_000);
    if (failoverBackoff !== undefined) updates["routing.retry_backoff_ms"] = String(failoverBackoff);
    for (const [key, value] of Object.entries(updates)) await setSetting(env.DB, key, value);
    await recordAudit(env.DB, { actor: admin.email, action: "settings.updated", detail: updates });
    return json({ ok: true, updated: Object.keys(updates) });
  }

  return null;
}
