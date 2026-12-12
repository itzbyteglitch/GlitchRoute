export type Protocol = "openai" | "anthropic" | "gemini";

export type AuthKind = "api_key" | "oauth" | "none";

export interface ModelCapabilities {
  chat: boolean;
  streaming: boolean;
  tools: boolean;
  structuredOutput: boolean;
  vision: boolean;
  audioInput: boolean;
  audioOutput: boolean;
  embeddings: boolean;
  imageGeneration: boolean;
}

export const CHAT_ONLY: ModelCapabilities = {
  chat: true,
  streaming: true,
  tools: true,
  structuredOutput: false,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
};

export interface CanonicalMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content: string | Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  name?: string;
  toolCallId?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;
}

export interface CanonicalTool {
  name: string;
  description?: string;
  parameters: unknown;
}

export interface CanonicalRequest {
  model: string;
  messages: CanonicalMessage[];
  stream: boolean;
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  stop?: string[];
  tools?: CanonicalTool[];
  toolChoice?: unknown;
  responseFormat?: unknown;
  seed?: number;
  user?: string;
  metadata?: Record<string, unknown>;
  /** Raw body fields we could not map, preserved and forwarded where safe. */
  passthrough: Record<string, unknown>;
  /** Extra request attributes that influence routing. */
  requirements: Partial<ModelCapabilities> & { minContextTokens?: number };
}

export interface CanonicalUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface CanonicalToolCall {
  id: string;
  name: string;
  arguments: string;
}

export interface CanonicalResponse {
  id: string;
  model: string;
  created: number;
  content: string;
  toolCalls: CanonicalToolCall[];
  finishReason: string;
  usage: CanonicalUsage;
  raw: unknown;
}

export type RoutingStrategy =
  | "auto"
  | "cache-optimized"
  | "context-optimized"
  | "context-relay"
  | "cost-optimized"
  | "expiry-first"
  | "fill-first"
  | "fusion"
  | "headroom"
  | "jev"
  | "least-used"
  | "lkgp"
  | "p2c"
  | "pipeline"
  | "priority"
  | "quota-weighted"
  | "random"
  | "reset-aware"
  | "reset-window"
  | "round-robin"
  | "strict-random"
  | "weighted";

export interface ProviderAccount {
  id: string;
  providerId: string;
  label: string;
  authKind: AuthKind;
  /** Encrypted at rest; never leaves the gateway. */
  credentialId: string | null;
  priority: number;
  weight: number;
  enabled: boolean;
  planLabel?: string;
  quotaTotal?: number;
  quotaUsed?: number;
  quotaResetAt?: string | null;
  lastUsedAt?: string | null;
  consecutiveUseCount?: number;
  backoffLevel?: number;
}

export interface Candidate {
  providerId: string;
  providerName: string;
  accountId: string;
  model: string;
  upstreamModel: string;
  protocol: Protocol;
  baseUrl: string;
  priority: number;
  weight: number;
  capabilities: ModelCapabilities;
  contextTokens: number;
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  quotaUsed?: number;
  quotaTotal?: number;
  quotaResetAt?: string | null;
  lastUsedAt?: string | null;
  consecutiveUseCount?: number;
  backoffLevel?: number;
  healthy: boolean;
  cooldownUntil?: number | null;
  latencyMs?: number | null;
  /** Exponentially weighted latency of successful calls; steadier than the last sample. */
  latencyEwmaMs?: number | null;
  /** Epoch ms until which this exact model is known to be unusable on this account. */
  modelBlockedUntil?: number | null;
  /** Failures since the last success on this account, used to stop retrying a dead account. */
  consecutiveFailures?: number;
  /** Rolling success ratio (0..1) from provider_health, null until there are samples. */
  successRate?: number | null;
  samples?: number;
  cacheHitRate?: number | null;
  freeTier?: boolean | null;
  freeConfidence?: "verified" | "provider" | "manual" | "inferred" | "unknown";
  /** False when the price is unknown, so 0 must not be read as "free". */
  pricingKnown?: boolean;
}

export interface RoutingContext {
  strategy: RoutingStrategy;
  requestedModel: string;
  stream: boolean;
  requirements: Partial<ModelCapabilities> & { minContextTokens?: number };
  /** Deterministic entropy source for tests. */
  random: () => number;
  /** Rotation counters provided by durable coordination. */
  counters: Record<string, number>;
  excluded: string[];
  /** Candidates already tried or known bad ("providerId:accountId:upstreamModel"). */
  excludedModels?: string[];
  /** Candidates this request already attempted; guarantees no candidate is tried twice. */
  attempted?: string[];
  /** Free-only route: paid and unknown-price candidates are never eligible, whatever the pool holds. */
  freeOnly?: boolean;
  estimatedPromptTokens: number;
}

export interface SelectionResult {
  candidate: Candidate | null;
  considered: number;
  eligible: number;
  reason: string;
  score?: number;
}
