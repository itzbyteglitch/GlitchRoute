import { describe, expect, it } from "vitest";
import { classifyFreeTier, freeTierLabel, isFreeEligible, type FreeConfidence } from "../packages/core/src/eligibility";
import { allowsModel, DEFAULT_ACCOUNT_MODEL_POLICY } from "../packages/core/src/account-models";
import { buildCandidates, resolveRoute, type AccountRecord, type ModelRecord, type ProviderRecord } from "../packages/core/src/resolver";

const provider: ProviderRecord = {
  id: "p1",
  name: "Test provider",
  baseUrl: "https://api.example.com/v1",
  protocol: "openai",
  enabled: true,
  priority: 0,
  timeoutMs: 30_000,
};

function model(
  overrides: Partial<ModelRecord> & { modelId: string },
): ModelRecord & { freeTier: boolean | null; freeConfidence: FreeConfidence } {
  return {
    id: `m_${overrides.modelId}`,
    providerId: "p1",
    displayName: overrides.modelId,
    capabilities: {
      chat: true,
      streaming: true,
      tools: true,
      structuredOutput: true,
      vision: false,
      audioInput: false,
      audioOutput: false,
      embeddings: false,
      imageGeneration: false,
    },
    contextTokens: 128_000,
    inputCostPerMTok: 1,
    outputCostPerMTok: 2,
    enabled: true,
    freeTier: null,
    freeConfidence: "unknown",
    ...overrides,
  };
}

function account(overrides: Partial<AccountRecord> = {}): AccountRecord {
  return {
    id: "a1",
    providerId: "p1",
    label: "Account 1",
    enabled: true,
    priority: 100,
    weight: 1,
    authKind: "api_key",
    credentialId: "c1",
    quotaTotal: null,
    quotaUsed: null,
    quotaResetAt: null,
    lastUsedAt: null,
    consecutiveUseCount: 0,
    backoffLevel: 0,
    healthy: true,
    cooldownUntil: null,
    latencyMs: null,
    cacheHitRate: null,
    ...overrides,
  };
}

function route(models: ModelRecord[], accounts: AccountRecord[], requestedModel: string) {
  return resolveRoute({
    requestedModel,
    providers: [provider],
    models,
    accounts,
    combos: [],
    defaultStrategy: "auto",
  });
}

/** The classification result and the stored model row use different field names. */
function toModel(result: { freeTier: boolean | null; confidence: FreeConfidence }) {
  return { freeTier: result.freeTier, freeConfidence: result.confidence };
}

describe("free-tier classification", () => {
  it("treats a published zero price as free", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      pricingKnown: true,
      modelId: "gpt-4o-mini",
    });
    expect(result.freeTier).toBe(true);
    expect(result.confidence).toBe("verified");
  });

  it("attributes a keyless provider's zero price to the provider tier", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      pricingKnown: true,
      providerFreeTier: true,
      modelId: "openai",
    });
    expect(result.freeTier).toBe(true);
    expect(result.confidence).toBe("provider");
  });

  it("treats a published price as paid even when the name says free", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 0.5,
      outputCostPerMTok: 1.5,
      pricingKnown: true,
      modelId: "deepseek-free",
    });
    expect(result.freeTier).toBe(false);
    expect(result.confidence).toBe("verified");
  });

  it("never calls an unknown price free, even with 'free' in the id", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      pricingKnown: false,
      modelId: "deepseek/deepseek-r1:free",
    });
    expect(result.freeTier).toBeNull();
    expect(result.confidence).toBe("inferred");
    expect(freeTierLabel(toModel(result))).toBe("possibly-free");
  });

  it("marks a model with no metadata as unknown", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 0,
      outputCostPerMTok: 0,
      pricingKnown: false,
      modelId: "mystery-model",
    });
    expect(result.freeTier).toBeNull();
    expect(result.confidence).toBe("unknown");
  });

  it("honours a manual override over pricing", () => {
    const result = classifyFreeTier({
      inputCostPerMTok: 3,
      outputCostPerMTok: 15,
      pricingKnown: true,
      modelId: "claude-sonnet-4-5",
      override: { freeTier: true, reason: "Granted a free quota" },
    });
    expect(result.freeTier).toBe(true);
    expect(result.confidence).toBe("manual");
    expect(isFreeEligible(toModel(result))).toBe(true);
  });
});

describe("account model policy", () => {
  const free = model({ modelId: "free-a", freeTier: true, freeConfidence: "verified" });
  const paid = model({ modelId: "paid-b", freeTier: false, freeConfidence: "verified" });
  const unknown = model({ modelId: "maybe-c", freeTier: null, freeConfidence: "inferred" });

  it("allows everything in all mode", () => {
    for (const candidate of [free, paid, unknown]) {
      expect(allowsModel(DEFAULT_ACCOUNT_MODEL_POLICY, candidate)).toBe(true);
    }
  });

  it("keeps only confirmed free models in free mode", () => {
    const policy = { mode: "free" as const, include: [], exclude: [], selected: [] };
    expect(allowsModel(policy, free)).toBe(true);
    expect(allowsModel(policy, paid)).toBe(false);
    expect(allowsModel(policy, unknown)).toBe(false);
  });

  it("restricts to the selected list in selected mode", () => {
    const policy = { mode: "selected" as const, include: [], exclude: [], selected: ["paid-b"] };
    expect(allowsModel(policy, paid)).toBe(true);
    expect(allowsModel(policy, free)).toBe(false);
  });

  it("supports glob include and exclude patterns", () => {
    const include = { mode: "filter" as const, include: ["paid-*"], exclude: [], selected: [] };
    expect(allowsModel(include, paid)).toBe(true);
    expect(allowsModel(include, free)).toBe(false);

    const exclude = { mode: "all" as const, include: [], exclude: ["maybe-?"], selected: [] };
    expect(allowsModel(exclude, unknown)).toBe(false);
    expect(allowsModel(exclude, free)).toBe(true);
  });
});

describe("routing profiles", () => {
  const free = model({ modelId: "free-a", freeTier: true, freeConfidence: "verified" });
  const paid = model({ modelId: "paid-b", freeTier: false, freeConfidence: "verified" });
  const unknown = model({ modelId: "maybe-c", freeTier: null, freeConfidence: "inferred" });

  it("excludes paid and unknown models from the free pool", () => {
    const result = route([free, paid, unknown], [account()], "free");
    expect(result.candidates.map((c) => c.upstreamModel)).toEqual(["free-a"]);
  });

  it("returns no candidates rather than falling back to paid models", () => {
    const result = route([paid, unknown], [account()], "free");
    expect(result.candidates).toHaveLength(0);
    expect(result.aliasNote).toMatch(/confirmed free/i);
  });

  it("filters the coding profile on advertised capabilities", () => {
    const noTools = model({
      modelId: "no-tools",
      capabilities: { ...free.capabilities, tools: false },
    });
    const result = route([free, noTools], [account()], "coding");
    expect(result.candidates.map((c) => c.upstreamModel)).toEqual(["free-a"]);
  });

  it("respects per-account model policy when building candidates", () => {
    const restricted = account({
      modelPolicy: { mode: "selected", include: [], exclude: [], selected: ["paid-b"] },
    });
    const candidates = buildCandidates(
      { requestedModel: "auto", providers: [provider], models: [free, paid], accounts: [restricted], combos: [], defaultStrategy: "auto" },
      {},
    );
    expect(candidates.map((c) => c.upstreamModel)).toEqual(["paid-b"]);
  });

  it("skips disabled accounts entirely", () => {
    const result = route([free], [account({ enabled: false })], "free");
    expect(result.candidates).toHaveLength(0);
  });
});
