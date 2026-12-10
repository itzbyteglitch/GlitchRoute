import type { ModelCapabilities, RoutingStrategy } from "./types";

export const ROUTING_STRATEGIES: readonly RoutingStrategy[] = [
  "auto",
  "cache-optimized",
  "context-optimized",
  "context-relay",
  "cost-optimized",
  "expiry-first",
  "fill-first",
  "fusion",
  "headroom",
  "jev",
  "least-used",
  "lkgp",
  "p2c",
  "pipeline",
  "priority",
  "quota-weighted",
  "random",
  "reset-aware",
  "reset-window",
  "round-robin",
  "strict-random",
  "weighted",
] as const;

export const STRATEGY_ALIASES: Record<string, RoutingStrategy> = {
  usage: "least-used",
  context: "context-optimized",
  "weekly-reset": "reset-window",
  "reset-window-order": "reset-window",
};

export function normalizeStrategy(value: unknown): RoutingStrategy {
  if (typeof value !== "string") return "priority";
  const v = value.trim().toLowerCase();
  const aliased = STRATEGY_ALIASES[v];
  if (aliased) return aliased;
  return (ROUTING_STRATEGIES as readonly string[]).includes(v) ? (v as RoutingStrategy) : "priority";
}

export const MODEL_ALIASES: Record<string, { strategy: RoutingStrategy; note: string }> = {
  auto: { strategy: "auto", note: "Balanced rules + score routing across all eligible candidates" },
  "auto/fast": { strategy: "p2c", note: "Lowest observed latency among healthy candidates" },
  "auto/cheap": { strategy: "cost-optimized", note: "Lowest blended token cost" },
  "auto/coding": { strategy: "auto", note: "Prefers high-capability tool/structured-output models" },
  "auto/smart": { strategy: "auto", note: "Prefers highest capability score" },
  "auto/lkgp": { strategy: "lkgp", note: "Last known good provider" },
  "auto/subscription": { strategy: "quota-weighted", note: "OAuth/subscription accounts with headroom" },
  "auto/thrifty": { strategy: "headroom", note: "Largest remaining quota headroom" },
  "auto/offline": { strategy: "least-used", note: "Least recently used eligible candidate" },
  "auto/chaos": { strategy: "strict-random", note: "Deck shuffle across all eligible candidates" },
};

export const CLIENT_KEY_PREFIX = "sk_gr_";

export const DEFAULT_CAPABILITIES: ModelCapabilities = {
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

export const CAPABILITY_LABELS: Array<keyof ModelCapabilities> = [
  "chat",
  "streaming",
  "tools",
  "structuredOutput",
  "vision",
  "audioInput",
  "audioOutput",
  "embeddings",
  "imageGeneration",
];

export const RETRYABLE_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

export const DEFAULT_RETRY_POLICY = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 2000,
  cooldownBaseMs: 15_000,
  cooldownMaxMs: 300_000,
};

export const SESSION_COOKIE = "gr_admin_session";
export const CSRF_COOKIE = "gr_csrf";
export const CSRF_HEADER = "x-glitchroute-csrf";
export const SESSION_TTL_SECONDS = 60 * 60 * 12;

export const USAGE_RETENTION_DAYS = 30;
export const LOG_RETENTION_DAYS = 14;
