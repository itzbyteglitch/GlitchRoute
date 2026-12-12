import type { Candidate, RoutingContext, SelectionResult } from "@glitchroute/shared";
import { isFreeEligible } from "./eligibility";
import { candidateKey } from "./failover";
import {
  compareByScore,
  compareP2C,
  healthScore,
  knownCost,
  lastUsedMs,
  latencyScore,
  quotaExhausted,
  remainingQuota,
  remainingQuotaFraction,
  resetAtMs,
} from "./scoring";

const byPriority = (a: Candidate, b: Candidate) =>
  a.priority - b.priority || b.weight - a.weight || a.providerId.localeCompare(b.providerId);

function pickWeighted(pool: Candidate[], random: () => number): Candidate {
  const total = pool.reduce((sum, c) => sum + Math.max(0.0001, c.weight), 0);
  let cursor = random() * total;
  for (const candidate of pool) {
    cursor -= Math.max(0.0001, candidate.weight);
    if (cursor <= 0) return candidate;
  }
  return pool[pool.length - 1]!;
}

function pickByLastUsed(pool: Candidate[]): Candidate {
  return [...pool].sort((a, b) => {
    const aBackoff = a.backoffLevel ?? 0;
    const bBackoff = b.backoffLevel ?? 0;
    if (aBackoff !== bBackoff) return aBackoff - bBackoff;
    return lastUsedMs(a) - lastUsedMs(b) || byPriority(a, b);
  })[0]!;
}

/** Deterministic deck shuffle so every candidate is used once per cycle. */
function deckOrder(pool: Candidate[], seed: number): Candidate[] {
  const ordered = [...pool].sort(byPriority);
  const keyed = ordered.map((c, i) => {
    let h = 2166136261 ^ seed;
    const s = `${candidateKey(c)}:${i}`;
    for (let k = 0; k < s.length; k++) {
      h ^= s.charCodeAt(k);
      h = Math.imul(h, 16777619);
    }
    return { c, k: h >>> 0 };
  });
  keyed.sort((a, b) => a.k - b.k);
  return keyed.map((entry) => entry.c);
}

function isCodeHeavy(ctx: RoutingContext): boolean {
  const text = JSON.stringify(ctx.requirements) + ctx.requestedModel;
  return /coding|code|vision|image/.test(text);
}

function resolveStrategy(candidates: Candidate[], ctx: RoutingContext): Candidate {
  const pool = candidates;
  const counterKey = `${ctx.strategy}:${ctx.requestedModel}`;
  const counter = ctx.counters[counterKey] ?? 0;

  switch (ctx.strategy) {
    case "priority":
    case "fill-first":
    case "pipeline": {
      // pipeline keeps provider tiers in priority order; the head of the pipeline wins.
      return [...pool].sort(byPriority)[0]!;
    }
    case "weighted":
      return pickWeighted(pool, ctx.random);
    case "round-robin": {
      const sorted = [...pool].sort(byPriority);
      const withUsage = sorted.filter((c) => c.lastUsedAt);
      if (withUsage.length > 0) return pickByLastUsed(withUsage);
      return sorted[counter % sorted.length]!;
    }
    case "least-used":
      return pickByLastUsed(pool);
    case "random":
      return pool[Math.floor(ctx.random() * pool.length)] ?? pool[0]!;
    case "strict-random":
      return deckOrder(pool, counter)[0]!;
    case "cost-optimized":
      return [...pool].sort((a, b) => knownCost(a) - knownCost(b) || byPriority(a, b))[0]!;
    case "quota-weighted": {
      const weightedPool = [...pool].sort((a, b) => remainingQuotaFraction(b) - remainingQuotaFraction(a));
      return pickWeighted(weightedPool, ctx.random);
    }
    case "headroom":
      return [...pool].sort(
        (a, b) => remainingQuota(b) - remainingQuota(a) || byPriority(a, b),
      )[0]!;
    case "reset-aware":
      return [...pool].sort((a, b) => {
        const resetDiff = resetAtMs(a) - resetAtMs(b);
        if (Number.isFinite(resetDiff) && resetDiff !== 0) return resetDiff;
        return remainingQuota(b) - remainingQuota(a) || byPriority(a, b);
      })[0]!;
    case "reset-window":
      return [...pool].sort((a, b) => {
        const resetDiff = resetAtMs(a) - resetAtMs(b);
        if (Number.isFinite(resetDiff) && resetDiff !== 0) return resetDiff;
        return byPriority(a, b);
      })[0]!;
    case "expiry-first":
      return [...pool].sort((a, b) => {
        const aFrac = a.quotaTotal ? 1 - remainingQuotaFraction(a) : -1;
        const bFrac = b.quotaTotal ? 1 - remainingQuotaFraction(b) : -1;
        if (aFrac !== bFrac) return bFrac - aFrac;
        return resetAtMs(a) - resetAtMs(b) || byPriority(a, b);
      })[0]!;
    case "context-optimized": {
      const needed = Math.max(ctx.estimatedPromptTokens, ctx.requirements.minContextTokens ?? 0);
      const fitting = pool.filter((c) => c.contextTokens >= needed);
      const usable = fitting.length > 0 ? fitting : pool;
      return [...usable].sort(
        (a, b) => a.contextTokens - b.contextTokens || knownCost(a) - knownCost(b),
      )[0]!;
    }
    case "context-relay":
      return [...pool].sort(
        (a, b) => b.contextTokens - a.contextTokens || byPriority(a, b),
      )[0]!;
    case "cache-optimized":
      return [...pool].sort((a, b) => {
        const cacheDiff = (b.cacheHitRate ?? 0) - (a.cacheHitRate ?? 0);
        if (Math.abs(cacheDiff) > 1e-9) return cacheDiff;
        return knownCost(a) - knownCost(b) || byPriority(a, b);
      })[0]!;
    case "lkgp":
      return [...pool].sort((a, b) => {
        if (a.healthy !== b.healthy) return a.healthy ? -1 : 1;
        return lastUsedMs(b) - lastUsedMs(a) || byPriority(a, b);
      })[0]!;
    case "p2c": {
      if (pool.length <= 2) return [...pool].sort(compareP2C)[0]!;
      const i = Math.floor(ctx.random() * pool.length);
      let j = Math.floor(ctx.random() * (pool.length - 1));
      if (j >= i) j++;
      return compareP2C(pool[i]!, pool[j]!) <= 0 ? pool[i]! : pool[j]!;
    }
    case "fusion": {
      // Fusion blends the top-scoring candidates from independent axes and takes the winner.
      const axes: Array<(c: Candidate) => number> = [
        (c) => healthScore(c),
        (c) => 1 / (1 + knownCost(c)),
        (c) => latencyScore(c),
        (c) => remainingQuotaFraction(c),
      ];
      const votes = new Map<string, number>();
      for (const axis of axes) {
        const best = [...pool].sort((a, b) => axis(b) - axis(a))[0];
        if (best) votes.set(candidateKey(best), (votes.get(candidateKey(best)) ?? 0) + 1);
      }
      return [...pool].sort((a, b) => {
        const voteDiff = (votes.get(candidateKey(b)) ?? 0) - (votes.get(candidateKey(a)) ?? 0);
        if (voteDiff !== 0) return voteDiff;
        return compareByScore(a, b);
      })[0]!;
    }
    case "jev": {
      // Local feature classifier: code-heavy prompts favour capability + reliability.
      const codeHeavy = isCodeHeavy(ctx);
      return [...pool].sort((a, b) => {
        if (codeHeavy) {
          const aCaps = (a.capabilities.tools ? 1 : 0) + (a.capabilities.structuredOutput ? 1 : 0);
          const bCaps = (b.capabilities.tools ? 1 : 0) + (b.capabilities.structuredOutput ? 1 : 0);
          if (aCaps !== bCaps) return bCaps - aCaps;
        }
        return compareByScore(a, b);
      })[0]!;
    }
    case "auto":
    default: {
      const needsVision = ctx.requirements.vision === true;
      const needsTools = ctx.requirements.tools === true;
      const needsEmbeddings = ctx.requirements.embeddings === true;
      const longContext = (ctx.requirements.minContextTokens ?? 0) > 100_000;
      let filtered = pool;
      if (needsVision) filtered = filtered.filter((c) => c.capabilities.vision);
      if (needsTools) filtered = filtered.filter((c) => c.capabilities.tools);
      if (needsEmbeddings) filtered = filtered.filter((c) => c.capabilities.embeddings);
      if (longContext) {
        const fitting = filtered.filter(
          (c) => c.contextTokens >= (ctx.requirements.minContextTokens ?? 0),
        );
        if (fitting.length > 0) filtered = fitting;
      }
      if (filtered.length === 0) filtered = pool;
      return [...filtered].sort(compareByScore)[0]!;
    }
  }
}

/**
 * An account that keeps failing is skipped until a probe or a success revives it. One failure is
 * not enough: a single 429 should not strand an account, only a run of them.
 */
function isDeadAccount(c: Candidate): boolean {
  return c.healthy === false && (c.consecutiveFailures ?? 0) >= 3;
}

export function selectCandidate(candidates: Candidate[], ctx: RoutingContext): SelectionResult {
  const considered = candidates.length;
  const excluded = new Set(ctx.excluded);
  const excludedModels = new Set(ctx.excludedModels ?? []);
  const attempted = new Set(ctx.attempted ?? []);
  /** Tell the caller why the pool is empty, and when it reopens, instead of leaving them to guess. */
  function emptyPoolReason(pool: Candidate[], excludedCount: number): string {
    const now = Date.now();
    const free = (c: Candidate) =>
      isFreeEligible({ freeTier: c.freeTier ?? null, freeConfidence: c.freeConfidence ?? "unknown" });
    if (ctx.freeOnly && !pool.some(free)) {
      return "no model with confirmed free eligibility is available for this route; it never falls back to a paid or unknown-price model";
    }
    const reopening = pool
      .map((candidate) => candidate.cooldownUntil ?? 0)
      .filter((until) => until > now)
      .sort((a, b) => a - b)[0];
    if (reopening) {
      const seconds = Math.max(1, Math.ceil((reopening - now) / 1000));
      return `every candidate for this model is cooling down after an upstream rate limit; retry in ${seconds}s`;
    }
    if (pool.length > 0 && pool.every(quotaExhausted)) {
      return "every candidate for this model has spent its quota; raise the quota or wait for the reset window";
    }
    if (pool.length > 0 && pool.every(isDeadAccount)) {
      return "every account for this model is failing repeatedly; the next health probe decides when it returns";
    }
    if (excludedCount > 0) {
      return `all ${excludedCount} candidate(s) were excluded after failing in this request`;
    }
    return "no candidate is currently eligible";
  }

// Only an active cooldown takes a candidate out of the pool. The sticky `healthy` flag is a
  // scoring signal (see healthScore); treating it as a hard gate would strand an account after a
  // single rate limit until something else probed it.
  const eligible = candidates.filter(
    (c) =>
      (c.cooldownUntil == null || c.cooldownUntil <= Date.now()) &&
      !quotaExhausted(c) &&
      !(c.modelBlockedUntil != null && c.modelBlockedUntil > Date.now()) &&
      !isDeadAccount(c) &&
      (!ctx.freeOnly ||
        isFreeEligible({ freeTier: c.freeTier ?? null, freeConfidence: c.freeConfidence ?? "unknown" })) &&
      !excluded.has(c.accountId) &&
      !excludedModels.has(candidateKey(c)) &&
      !attempted.has(candidateKey(c)),
  );
  if (eligible.length === 0) {
    return {
      candidate: null,
      considered,
      eligible: 0,
      reason:
        considered === 0
          ? "no candidates matched the requested model"
          : emptyPoolReason(candidates, excluded.size),
    };
  }
  const winner = resolveStrategy(eligible, ctx);
  return {
    candidate: winner,
    considered,
    eligible: eligible.length,
    reason: `${ctx.strategy} selected ${winner.providerId}/${winner.upstreamModel}`,
  };
}
