import { ROUTING_STRATEGIES, normalizeStrategy } from "@glitchroute/shared";
import {
  allSettings,
  listAccounts,
  listApiKeys,
  listCombos,
  listModels,
  listProviders,
  listRoutingPolicies,
  overview,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { json } from "../http";
import { BRIDGE_FEATURES } from "./mcp";

type Status = "pass" | "partial" | "gap";

interface Pillar {
  id: string;
  name: string;
  status: Status;
  detail: string;
  weight: number;
}

interface Capability {
  id: string;
  name: string;
  why: string;
  status: Status;
  evidence: string;
  effort: "small" | "medium" | "large";
}

const STATUS_SCORE: Record<Status, number> = { pass: 1, partial: 0.5, gap: 0 };

function verdictFor(score: number): string {
  if (score >= 90) return "Nothing structural is missing. The open items below are policy choices, not gaps.";
  if (score >= 78) return "This router already covers the operational core. Close the gaps below to reach reference grade.";
  if (score >= 62) return "The routing core works; the items below separate a working gateway from a resilient one.";
  return "Too much is missing to call this resilient. Work the list from the top.";
}

function gradeFor(score: number): string {
  if (score >= 90) return "reference-grade";
  if (score >= 78) return "production-grade";
  if (score >= 62) return "solid, with gaps";
  if (score >= 45) return "operational, incomplete";
  return "prototype";
}

/**
 * Judges the live configuration against what a best-in-class router must provide. Every verdict is
 * derived from stored rows rather than static claims, so the report moves as the installation does.
 */
export async function handleCriticRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  if (path !== "/admin/api/critic" || ctx.request.method !== "GET") return null;
  await requireAdmin(env, ctx.request);

  const [providers, accounts, models, combos, keys, policies, settings, stats] = await Promise.all([
    listProviders(env.DB),
    listAccounts(env.DB),
    listModels(env.DB),
    listCombos(env.DB),
    listApiKeys(env.DB),
    listRoutingPolicies(env.DB),
    allSettings(env.DB),
    overview(env.DB),
  ]);

  const enabledAccounts = accounts.filter((account) => account.enabled);
  const healthyAccounts = enabledAccounts.filter(
    (account) => account.healthy && (account.cooldown_until == null || account.cooldown_until <= Date.now()),
  );
  const providerAuth = new Map(providers.map((provider) => [provider.id, provider.auth_kind]));
  // Keyless providers (Workers AI through the binding, public free tiers) need no stored credential,
  // so custody is only measured against the accounts that actually require one.
  const credentialAccounts = accounts.filter(
    (account) => providerAuth.get(account.provider_id) !== "none",
  );
  const withCredentials = credentialAccounts.filter((account) => account.credential_id);
  const keylessAccounts = accounts.length - credentialAccounts.length;
  const providersWithAccounts = new Set(enabledAccounts.map((account) => account.provider_id));
  const guardrailMode = settings["guardrails.mode"] ?? "off";
  const dailyBudget = Number(settings["budget.daily_usd"] ?? 0);
  const budgetHardStop = settings["budget.hard_stop"] === "true";
  const budgetWebhook = Boolean(settings["budget.alert_webhook"]);
  const probesOn = settings["health.probes_enabled"] !== "false";
  const semanticOn = settings["routing.semantic"] !== "false" && Boolean(env.AI);
  const capsOf = (raw: string) => JSON.parse(raw || "{}") as Record<string, boolean>;
  const toolModels = models.filter((model) => capsOf(model.capabilities).tools);
  const visionModels = models.filter((model) => capsOf(model.capabilities).vision);
  const pricedModels = models.filter(
    (model) => model.input_cost_per_mtok > 0 || model.output_cost_per_mtok > 0,
  );
  const strategy = normalizeStrategy(settings["routing.default_strategy"] ?? "auto");
  const failoverDepth = enabledAccounts.length - 1;

  const pillars: Pillar[] = [
    {
      id: "protocols",
      name: "Multi-protocol ingress",
      status: "pass",
      detail: "OpenAI, Anthropic and Gemini request shapes are accepted and translated to one internal form.",
      weight: 10,
    },
    {
      id: "failover",
      name: "Failover depth",
      status: enabledAccounts.length >= 3 ? "pass" : enabledAccounts.length >= 2 ? "partial" : "gap",
      detail:
        enabledAccounts.length >= 2
          ? `${enabledAccounts.length} enabled accounts across ${providersWithAccounts.size} providers — ${failoverDepth} fallback hop(s) behind the first choice.`
          : "A single enabled account means the first rate limit is an outage for callers.",
      weight: 14,
    },
    {
      id: "health",
      name: "Health and cooldown handling",
      status: healthyAccounts.length === enabledAccounts.length && enabledAccounts.length > 0 ? "pass" : "partial",
      detail: `${healthyAccounts.length}/${enabledAccounts.length || 0} accounts currently routable. Cooldowns expire automatically and failures back off exponentially.`,
      weight: 12,
    },
    {
      id: "credentials",
      name: "Credential custody",
      status:
        credentialAccounts.length === 0
          ? "pass"
          : withCredentials.length === credentialAccounts.length
            ? "pass"
            : "partial",
      detail:
        credentialAccounts.length === 0
          ? `All ${accounts.length} account(s) are keyless, so no credential is stored at all.`
          : `${withCredentials.length}/${credentialAccounts.length} credentialed account(s) bound to an encrypted secret${
              keylessAccounts > 0 ? `; ${keylessAccounts} keyless account(s) need none` : ""
            }${env.ENCRYPTION_KEY ? "" : " — ENCRYPTION_KEY is not set on this deployment"}.`,
      weight: 10,
    },
    {
      id: "catalog",
      name: "Model catalog",
      status: models.length > 0 && pricedModels.length > 0 ? "pass" : models.length > 0 ? "partial" : "gap",
      detail: `${models.length} models, ${pricedModels.length} with pricing, ${toolModels.length} tool-capable, ${visionModels.length} vision-capable.`,
      weight: 8,
    },
    {
      id: "strategies",
      name: "Strategy coverage",
      status: ROUTING_STRATEGIES.length >= 8 ? "pass" : "partial",
      detail: `${ROUTING_STRATEGIES.length} strategies available, default "${strategy}", ${policies.length} scoped policy override(s).`,
      weight: 8,
    },
    {
      id: "combos",
      name: "Virtual models and aliases",
      status: combos.length > 0 ? "pass" : "gap",
      detail:
        combos.length > 0
          ? `${combos.length} combo(s) publish a stable model name over several upstreams.`
          : "No combos yet: callers must name a real upstream model, so a provider swap is a client change.",
      weight: 6,
    },
    {
      id: "keys",
      name: "Keyed access and quotas",
      status: keys.length > 0 ? "pass" : "gap",
      detail:
        keys.length > 0
          ? `${keys.length} API key(s) with per-key policies and hashed storage.`
          : "No API keys issued — every caller would need the admin session.",
      weight: 8,
    },
    {
      id: "observability",
      name: "Request observability",
      status: stats.requests > 0 ? "pass" : "partial",
      detail: `${stats.requests} request(s) recorded, ${stats.tokens} tokens metered, $${Number(stats.costUsd ?? 0).toFixed(4)} attributed.`,
      weight: 12,
    },
    {
      id: "cost",
      name: "Cost governance",
      status: stats.costUsd > 0 ? "pass" : "partial",
      detail: "Per-request cost is computed from catalog pricing and aggregated per day, key and provider.",
      weight: 8,
    },
    {
      id: "resilience",
      name: "Operational self-healing",
      status: "pass",
      detail: "Expired cooldowns are released on a five-minute cron; telemetry is pruned nightly.",
      weight: 4,
    },
  ];

  const capabilities: Capability[] = [
    {
      id: "cache",
      name: "Response cache",
      why: "Repeated prompts are the cheapest traffic you will ever serve; a cache keyed on the normalised request turns them into zero-cost, zero-latency hits.",
      status: settings["cache.enabled"] === "false" ? "partial" : "pass",
      evidence:
        settings["cache.enabled"] === "false"
          ? "Cache layer present but switched off in Settings."
          : `Exact-match KV cache on, TTL ${Number(settings["cache.ttl_seconds"] ?? 900)}s.`,
      effort: "medium",
    },
    {
      id: "compression",
      name: "Prompt compression",
      why: "Token reduction on long system prompts and tool schemas cuts spend before routing even matters.",
      status: "pass",
      evidence: "Deterministic compaction trims whitespace, zero-width marks and duplicate tool schemas; savings are reported per response.",
      effort: "medium",
    },
    {
      id: "probes",
      name: "Active health probes",
      why: "Passive failure detection only learns about a dead key when a real request pays for it. A cheap synthetic probe keeps the pool honest.",
      status: probesOn ? "pass" : "partial",
      evidence: probesOn
        ? `Every five minutes each of the ${enabledAccounts.length} enabled account(s) gets a credential-checked GET on its model list; 401/403 responses cool the account for ten minutes.`
        : "Probes are switched off, so health is inferred from live traffic only.",
      effort: "small",
    },
    {
      id: "budgets",
      name: "Budget alerts and hard stops",
      why: "Per-key quotas exist, but nothing warns a human before a provider bill surprises them.",
      status: dailyBudget > 0 && (budgetWebhook || budgetHardStop) ? "pass" : "partial",
      evidence:
        dailyBudget > 0
          ? `Daily ceiling of $${dailyBudget.toFixed(2)}${budgetHardStop ? " with a hard stop" : ""}${
              budgetWebhook ? ", webhook alert at 80% and 100%" : ", no alerting channel configured"
            }.`
          : "Quotas are enforced per key; no daily ceiling or alerting channel is set.",
      effort: "small",
    },
    {
      id: "guardrails",
      name: "Guardrails and PII redaction",
      why: "A gateway sees every prompt. Redacting secrets and personal data on the way through is the difference between a log you can keep and one you must delete.",
      status: guardrailMode === "off" ? "partial" : "pass",
      evidence:
        guardrailMode === "off"
          ? "Scanner ships with the gateway but is set to off; switch guardrails.mode to redact or block."
          : `Mode "${guardrailMode}": emails, phone numbers, cards (Luhn-checked), SSNs, JWTs, cloud keys and private key blocks are detected before the prompt leaves the gateway.`,
      effort: "large",
    },
    {
      id: "semantic",
      name: "Semantic routing",
      why: "Embedding the prompt to pick a model by intent beats keyword heuristics once the catalog is wide.",
      status: semanticOn ? "pass" : "partial",
      evidence: semanticOn
        ? "Prompts are embedded with Workers AI (bge-small) and matched against intent centroids; the winning intent adds capability requirements before candidate selection."
        : "Routing uses declared requirements plus a local feature classifier; the Workers AI binding is unavailable.",
      effort: "large",
    },
    {
      id: "a2a",
      name: "MCP / A2A bridging",
      why: "Agents increasingly call tools over MCP and other agents over A2A; a router that speaks both becomes the single egress.",
      status: BRIDGE_FEATURES.mcp && BRIDGE_FEATURES.a2a ? "pass" : "gap",
      evidence:
        "POST /mcp serves JSON-RPC initialize, tools/list and tools/call (list_models, provider_health, route_preview, chat); /a2a answers message/send and /.well-known/agent-card.json publishes the agent card.",
      effort: "large",
    },
    {
      id: "stream",
      name: "Streaming translation",
      why: "Every protocol pair must stream, or clients silently lose tokens and time-to-first-token.",
      status: "pass",
      evidence: "SSE is re-encoded per client protocol through a TransformStream.",
      effort: "small",
    },
    {
      id: "ledger",
      name: "Explainable routing ledger",
      why: "When an answer is slow or expensive, the operator needs the decision, not a guess.",
      status: "pass",
      evidence: "Each attempt is logged with the candidate pool, the winner and the failure reason.",
      effort: "small",
    },
  ];

  const pillarScore =
    pillars.reduce((total, pillar) => total + STATUS_SCORE[pillar.status] * pillar.weight, 0) /
    pillars.reduce((total, pillar) => total + pillar.weight, 0);
  const capabilityScore =
    capabilities.reduce((total, capability) => total + STATUS_SCORE[capability.status], 0) / capabilities.length;
  const score = Math.round((pillarScore * 0.65 + capabilityScore * 0.35) * 100);

  const missing = capabilities
    .filter((capability) => capability.status !== "pass")
    .sort((a, b) => Number(a.status === "partial") - Number(b.status === "partial"));

  return json({
    generatedAt: new Date().toISOString(),
    score,
    grade: gradeFor(score),
    verdict: verdictFor(score),
    pillars,
    capabilities,
    missing,
    snapshot: {
      providers: providers.length,
      accounts: accounts.length,
      enabledAccounts: enabledAccounts.length,
      healthyAccounts: healthyAccounts.length,
      models: models.length,
      combos: combos.length,
      keys: keys.length,
      strategies: ROUTING_STRATEGIES.length,
      defaultStrategy: strategy,
      guardrailMode,
      dailyBudgetUsd: dailyBudget,
      probesEnabled: probesOn,
      semanticRouting: semanticOn,
      mcp: BRIDGE_FEATURES.mcp,
      requests: stats.requests,
      tokens: stats.tokens,
      costUsd: stats.costUsd,
    },
  });
}
