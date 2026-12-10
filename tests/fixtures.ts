import type { Candidate, ModelCapabilities } from "@glitchroute/shared";

const caps: ModelCapabilities = {
  chat: true,
  streaming: true,
  tools: true,
  structuredOutput: true,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
};

export function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    providerId: "provider-a",
    providerName: "Provider A",
    accountId: "account-a",
    model: "auto",
    upstreamModel: "model-a",
    protocol: "openai",
    baseUrl: "https://api.example.com/v1",
    priority: 10,
    weight: 1,
    capabilities: caps,
    contextTokens: 128000,
    inputCostPerMTok: 1,
    outputCostPerMTok: 2,
    quotaUsed: 0,
    quotaTotal: 1000,
    quotaResetAt: "2026-12-20T00:00:00.000Z",
    lastUsedAt: null,
    consecutiveUseCount: 0,
    backoffLevel: 0,
    healthy: true,
    cooldownUntil: null,
    latencyMs: 400,
    cacheHitRate: 0.2,
    ...overrides,
  };
}

export function context(overrides: Record<string, unknown> = {}) {
  return {
    strategy: "priority" as const,
    requestedModel: "auto",
    stream: false,
    requirements: {},
    random: () => 0.42,
    counters: {},
    excluded: [] as string[],
    estimatedPromptTokens: 100,
    ...overrides,
  };
}
