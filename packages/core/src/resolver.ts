import {
  MODEL_ALIASES,
  ROUTING_PROFILES,
  normalizeStrategy,
  type Candidate,
  type ModelCapabilities,
  type Protocol,
  type RoutingStrategy,
} from "@glitchroute/shared";
import { allowsModel, DEFAULT_ACCOUNT_MODEL_POLICY, type AccountModelPolicy } from "./account-models";
import { isFreeEligible, type FreeConfidence } from "./eligibility";

export interface ProviderRecord {
  id: string;
  name: string;
  baseUrl: string;
  protocol: Protocol;
  enabled: boolean;
  priority: number;
  timeoutMs: number;
}

export interface ModelRecord {
  id: string;
  providerId: string;
  modelId: string;
  displayName: string;
  capabilities: ModelCapabilities;
  contextTokens: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  enabled: boolean;
  freeTier?: boolean | null;
  freeConfidence?: FreeConfidence;
  /** False when the provider publishes no price and 0 is a placeholder, not a real zero. */
  pricingKnown?: boolean;
}

export interface AccountRecord {
  id: string;
  providerId: string;
  label: string;
  enabled: boolean;
  priority: number;
  weight: number;
  authKind: "api_key" | "oauth" | "none";
  credentialId: string | null;
  quotaTotal: number | null;
  quotaUsed: number | null;
  quotaResetAt: string | null;
  lastUsedAt: string | null;
  consecutiveUseCount: number;
  backoffLevel: number;
  healthy: boolean;
  cooldownUntil: number | null;
  latencyMs: number | null;
  cacheHitRate: number | null;
  /** Rolling success ratio from provider_health; null until there are samples. */
  successRate?: number | null;
  samples?: number;
  consecutiveFailures?: number;
  latencyEwmaMs?: number | null;
  modelPolicy?: AccountModelPolicy;
}

export interface ComboRecord {
  id: string;
  name: string;
  strategy: string;
  enabled: boolean;
  candidates: Array<{ providerId: string | null; model: string; weight: number; position: number }>;
}

/** The request shape decides which models are even eligible: a chat call must never land on an embedding model. */
export type RequestKind = "chat" | "embedding" | "image";

export interface ResolveInput {
  kind?: RequestKind;
  requestedModel: string;
  providers: ProviderRecord[];
  models: ModelRecord[];
  accounts: AccountRecord[];
  combos: ComboRecord[];
  defaultStrategy: RoutingStrategy;
  modelStrategies?: Record<string, RoutingStrategy>;
  estimatedPromptTokens?: number;
  requirements?: Partial<ModelCapabilities> & { minContextTokens?: number };
  /** "providerId:accountId:modelId" -> epoch ms until which that model is unusable there. */
  blockedModels?: Map<string, number>;
}

export interface ResolvedRoute {
  kind: "model" | "combo" | "auto" | "profile" | "workflow";
  label: string;
  strategy: RoutingStrategy;
  /** The route promised free-only service, so no paid or unknown-price candidate may be used. */
  freeOnly?: boolean;
  candidates: Candidate[];
  aliasNote?: string;
}

export function resolveAlias(requested: string): { strategy: RoutingStrategy; note?: string } | null {
  const entry = MODEL_ALIASES[requested.toLowerCase()];
  return entry ? { strategy: entry.strategy, note: entry.note } : null;
}

function toCandidate(
  provider: ProviderRecord,
  model: ModelRecord,
  account: AccountRecord,
  requestedModel: string,
  blockedModels?: Map<string, number>,
): Candidate {
  return {
    providerId: provider.id,
    providerName: provider.name,
    accountId: account.id,
    model: requestedModel,
    upstreamModel: model.modelId,
    protocol: provider.protocol,
    baseUrl: provider.baseUrl,
    priority: account.priority + provider.priority,
    weight: account.weight,
    capabilities: model.capabilities,
    contextTokens: model.contextTokens,
    inputCostPerMTok: model.inputCostPerMTok,
    outputCostPerMTok: model.outputCostPerMTok,
    quotaUsed: account.quotaUsed ?? undefined,
    quotaTotal: account.quotaTotal ?? undefined,
    quotaResetAt: account.quotaResetAt,
    lastUsedAt: account.lastUsedAt,
    consecutiveUseCount: account.consecutiveUseCount,
    backoffLevel: account.backoffLevel,
    healthy: account.healthy && account.enabled && provider.enabled && model.enabled,
    cooldownUntil: account.cooldownUntil,
    latencyMs: account.latencyMs,
    latencyEwmaMs: account.latencyEwmaMs ?? null,
    successRate: account.successRate ?? null,
    samples: account.samples ?? 0,
    consecutiveFailures: account.consecutiveFailures ?? 0,
    cacheHitRate: account.cacheHitRate,
    freeTier: model.freeTier ?? null,
    freeConfidence: model.freeConfidence ?? "unknown",
    pricingKnown: model.pricingKnown !== false,
    modelBlockedUntil: blockedModels?.get(`${provider.id}:${account.id}:${model.modelId}`) ?? null,
  };
}

function accountsFor(accounts: AccountRecord[], providerId: string) {
  return accounts.filter((a) => a.providerId === providerId && a.enabled);
}

function supportsKind(capabilities: ModelCapabilities, kind: RequestKind): boolean {
  if (kind === "embedding") return capabilities.embeddings;
  if (kind === "image") return capabilities.imageGeneration;
  return capabilities.chat;
}

export function buildCandidates(
  input: ResolveInput,
  selector: { modelId?: string; providerId?: string | null },
): Candidate[] {
  const kind = input.kind ?? "chat";
  const providers = new Map(input.providers.filter((p) => p.enabled).map((p) => [p.id, p]));
  const models = input.models.filter(
    (m) =>
      m.enabled &&
      providers.has(m.providerId) &&
      supportsKind(m.capabilities, kind) &&
      (selector.modelId === undefined || m.modelId === selector.modelId || m.id === selector.modelId) &&
      (!selector.providerId || m.providerId === selector.providerId),
  );
  const out: Candidate[] = [];
  for (const model of models) {
    const provider = providers.get(model.providerId);
    if (!provider) continue;
    const policyModel = {
      id: model.id,
      modelId: model.modelId,
      freeTier: model.freeTier ?? null,
      freeConfidence: model.freeConfidence ?? ("unknown" as FreeConfidence),
    };
    for (const account of accountsFor(input.accounts, provider.id)) {
      if (!allowsModel(account.modelPolicy ?? DEFAULT_ACCOUNT_MODEL_POLICY, policyModel)) continue;
      out.push(toCandidate(provider, model, account, input.requestedModel, input.blockedModels));
    }
  }
  return out;
}

type ProfileFilter = "none" | "free" | "coding" | "cheap";

function applyProfileFilter(candidates: Candidate[], filter: ProfileFilter): Candidate[] {
  if (filter === "free") {
    return candidates.filter((c) =>
      isFreeEligible({
        freeTier: c.freeTier ?? null,
        freeConfidence: c.freeConfidence ?? "unknown",
      }),
    );
  }
  if (filter === "coding") {
    return candidates.filter((c) => c.capabilities.tools && c.capabilities.structuredOutput);
  }
  return candidates;
}

/**
 * Resolves a requested model name to a routing plan.
 * Order: combo name -> model alias (auto/*) -> exact model -> "auto" fallback.
 */
export function resolveRoute(input: ResolveInput): ResolvedRoute {
  const requested = input.requestedModel.trim();
  const lower = requested.toLowerCase();
  const strategyOverride = input.modelStrategies?.[requested] ?? input.modelStrategies?.[lower];

  const combo = input.combos.find((c) => c.enabled && (c.name === requested || c.name === lower));
  if (combo) {
    const candidates: Candidate[] = [];
    for (const step of [...combo.candidates].sort((a, b) => a.position - b.position)) {
      const stepCandidates = buildCandidates(
        { ...input, requestedModel: step.model },
        { modelId: step.model, providerId: step.providerId },
      );
      for (const candidate of stepCandidates) {
        candidates.push({ ...candidate, weight: step.weight * candidate.weight, model: requested });
      }
    }
    return {
      kind: "combo",
      label: combo.name,
      strategy: strategyOverride ?? normalizeStrategy(combo.strategy),
      candidates,
    };
  }

  const alias = resolveAlias(lower);
  if (alias || lower === "auto") {
    const strategy = strategyOverride ?? alias?.strategy ?? input.defaultStrategy;
    const profile = ROUTING_PROFILES.find((entry) => entry.id === lower);
    const filter: ProfileFilter = profile ? profile.filter : "none";
    const candidates = applyProfileFilter(buildCandidates(input, {}), filter);
    const emptyNote =
      filter === "free" && candidates.length === 0
        ? "No model has confirmed free eligibility. Add a free-tier account or set a manual classification."
        : undefined;
    return {
      kind: profile ? "profile" : "auto",
      label: requested,
      strategy,
      freeOnly: filter === "free",
      candidates,
      aliasNote: emptyNote ?? profile?.summary ?? alias?.note,
    };
  }

  const exact = buildCandidates(input, { modelId: requested });
  if (exact.length > 0) {
    return {
      kind: "model",
      label: requested,
      strategy: strategyOverride ?? input.defaultStrategy,
      candidates: exact,
    };
  }

  // A known model that cannot serve this request kind must fail loudly instead of being swapped for another model.
  const known = input.models.some((m) => m.enabled && (m.modelId === requested || m.id === requested));
  if (known) {
    return {
      kind: "model",
      label: requested,
      strategy: strategyOverride ?? input.defaultStrategy,
      candidates: [],
      aliasNote: `"${requested}" does not support ${input.kind ?? "chat"} requests`,
    };
  }

  return {
    kind: "auto",
    label: "auto",
    strategy: strategyOverride ?? input.defaultStrategy,
    candidates: buildCandidates(input, {}),
    aliasNote: `"${requested}" is not a registered model; routed through auto selection`,
  };
}
