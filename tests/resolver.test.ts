import { describe, expect, it } from "vitest";
import { resolveRoute, type ResolveInput } from "@glitchroute/core";

const baseInput: ResolveInput = {
  requestedModel: "auto",
  defaultStrategy: "auto",
  providers: [
    {
      id: "openai",
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      protocol: "openai",
      enabled: true,
      priority: 100,
      timeoutMs: 60000,
    },
  ],
  models: [
    {
      id: "m1",
      providerId: "openai",
      modelId: "gpt-4o-mini",
      displayName: "GPT-4o mini",
      capabilities: {
        chat: true,
        streaming: true,
        tools: true,
        structuredOutput: true,
        vision: true,
        audioInput: false,
        audioOutput: false,
        embeddings: false,
        imageGeneration: false,
      },
      contextTokens: 128000,
      inputCostPerMTok: 0.15,
      outputCostPerMTok: 0.6,
      enabled: true,
    },
  ],
  accounts: [
    {
      id: "a1",
      providerId: "openai",
      label: "primary",
      enabled: true,
      priority: 10,
      weight: 1,
      authKind: "api_key",
      credentialId: "cred",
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
    },
  ],
  combos: [],
};

describe("model resolution", () => {
  it("resolves exact model matches", () => {
    const route = resolveRoute({ ...baseInput, requestedModel: "gpt-4o-mini" });
    expect(route.kind).toBe("model");
    expect(route.candidates).toHaveLength(1);
    expect(route.candidates[0]?.upstreamModel).toBe("gpt-4o-mini");
  });

  it("maps auto aliases to strategies", () => {
    expect(resolveRoute({ ...baseInput, requestedModel: "auto/fast" }).strategy).toBe("p2c");
    expect(resolveRoute({ ...baseInput, requestedModel: "auto/cheap" }).strategy).toBe("cost-optimized");
    expect(resolveRoute({ ...baseInput, requestedModel: "auto/chaos" }).strategy).toBe("strict-random");
    expect(resolveRoute({ ...baseInput, requestedModel: "auto/lkgp" }).strategy).toBe("lkgp");
  });

  it("falls back to auto for unknown models", () => {
    const route = resolveRoute({ ...baseInput, requestedModel: "does-not-exist" });
    expect(route.kind).toBe("auto");
    expect(route.candidates.length).toBeGreaterThan(0);
    expect(route.aliasNote).toContain("not a registered model");
  });

  it("resolves combos and applies their strategy and weights", () => {
    const route = resolveRoute({
      ...baseInput,
      requestedModel: "fast",
      combos: [
        {
          id: "c1",
          name: "fast",
          strategy: "weighted",
          enabled: true,
          candidates: [{ providerId: null, model: "gpt-4o-mini", weight: 2, position: 0 }],
        },
      ],
    });
    expect(route.kind).toBe("combo");
    expect(route.strategy).toBe("weighted");
    expect(route.candidates[0]?.weight).toBe(2);
  });

  it("honours model-specific strategy overrides", () => {
    const route = resolveRoute({
      ...baseInput,
      requestedModel: "gpt-4o-mini",
      modelStrategies: { "gpt-4o-mini": "least-used" },
    });
    expect(route.strategy).toBe("least-used");
  });

  it("builds no candidates for disabled providers", () => {
    const route = resolveRoute({
      ...baseInput,
      requestedModel: "gpt-4o-mini",
      providers: baseInput.providers.map((p) => ({ ...p, enabled: false })),
    });
    expect(route.candidates).toHaveLength(0);
  });
});
