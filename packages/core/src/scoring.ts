import type { Candidate } from "@glitchroute/shared";

export function blendedCost(c: Candidate): number {
  return c.inputCostPerMTok * 0.75 + c.outputCostPerMTok * 0.25;
}

/** An unknown price is not a zero price: 0 in the cost column means "not published". */
export function priceKnown(c: Candidate): boolean {
  return c.pricingKnown !== false;
}

/** Cost used for ranking: unknown pricing sorts behind every known price instead of ahead of it. */
export function knownCost(c: Candidate): number {
  return priceKnown(c) ? blendedCost(c) : Number.POSITIVE_INFINITY;
}

/** An account with no quota left cannot serve the request, however good its other scores are. */
export function quotaExhausted(c: Candidate): boolean {
  if (c.quotaTotal === undefined || c.quotaTotal === null || c.quotaTotal <= 0) return false;
  return remainingQuota(c) <= 0;
}

export function remainingQuota(c: Candidate): number {
  if (c.quotaTotal === undefined || c.quotaTotal === null) return Number.POSITIVE_INFINITY;
  return Math.max(0, c.quotaTotal - (c.quotaUsed ?? 0));
}

export function remainingQuotaFraction(c: Candidate): number {
  if (!c.quotaTotal || c.quotaTotal <= 0) return 1;
  return Math.min(1, Math.max(0, remainingQuota(c) / c.quotaTotal));
}

export function resetAtMs(c: Candidate): number {
  if (!c.quotaResetAt) return Number.POSITIVE_INFINITY;
  const t = Date.parse(c.quotaResetAt);
  return Number.isFinite(t) ? t : Number.POSITIVE_INFINITY;
}

export function lastUsedMs(c: Candidate): number {
  if (!c.lastUsedAt) return 0;
  const t = Date.parse(c.lastUsedAt);
  return Number.isFinite(t) ? t : 0;
}

/** Health score in [0,1]: healthy accounts score high, backed-off accounts low. */
export function healthScore(c: Candidate): number {
  if (!c.healthy) return 0;
  const backoff = Math.min(5, Math.max(0, c.backoffLevel ?? 0));
  return 1 / (1 + backoff * 0.35);
}

export function latencyScore(c: Candidate): number {
  const ms = c.latencyEwmaMs ?? c.latencyMs;
  if (!ms || ms <= 0) return 0.5;
  return 1 / (1 + ms / 1200);
}

/**
 * Observed success ratio, smoothed towards a 0.9 prior so one lucky call does not outrank a
 * provider with a long clean record, and one failure does not bury a good one.
 */
export function reliabilityScore(c: Candidate): number {
  const samples = c.samples ?? 0;
  if (c.successRate == null || samples <= 0) return 1;
  const priorWeight = 4;
  const prior = 0.9;
  return (c.successRate * samples + prior * priorWeight) / (samples + priorWeight);
}

export function capabilityScore(c: Candidate): number {
  const caps = c.capabilities;
  return (
    (caps.chat ? 1 : 0) +
    (caps.tools ? 1 : 0) +
    (caps.structuredOutput ? 1 : 0) +
    (caps.vision ? 1 : 0) +
    (caps.embeddings ? 1 : 0) +
    (caps.imageGeneration ? 1 : 0)
  );
}

/** Composite score used by `auto`, `fusion`, `p2c` and `jev`. Higher is better. */
export function compositeScore(c: Candidate): number {
  const health = healthScore(c);
  const reliability = reliabilityScore(c);
  const costTerm = priceKnown(c) ? 1 / (1 + blendedCost(c) / 5) : 0;
  const quota = remainingQuotaFraction(c);
  const latency = latencyScore(c);
  const capability = capabilityScore(c) / 6;
  return (
    health * 0.28 +
    reliability * 0.16 +
    costTerm * 0.2 +
    quota * 0.14 +
    latency * 0.14 +
    capability * 0.08
  );
}

export function compareByScore(a: Candidate, b: Candidate): number {
  const diff = compositeScore(b) - compositeScore(a);
  if (Math.abs(diff) > 1e-9) return diff;
  return a.priority - b.priority;
}

export function compareP2C(a: Candidate, b: Candidate): number {
  const diff = compositeScore(b) - compositeScore(a);
  if (Math.abs(diff) > 1e-9) return diff;
  const latencyA = a.latencyMs ?? Number.MAX_SAFE_INTEGER;
  const latencyB = b.latencyMs ?? Number.MAX_SAFE_INTEGER;
  if (latencyA !== latencyB) return latencyA - latencyB;
  return a.priority - b.priority;
}
