/**
 * Failover policy.
 *
 * The executor walks a candidate pool and needs three bounded answers: how many upstream calls a
 * single client request may spend, how long it may keep trying, and how long it waits between
 * attempts. Those are settings, not constants, so an operator can trade latency for resilience
 * without a deploy. Everything here is pure so the policy can be tested without a Worker.
 */

export interface FailoverLimits {
  /** Upstream calls one client request may spend, including the first. */
  maxAttempts: number;
  /** Wall-clock budget from request start; no new attempt begins after it. */
  deadlineMs: number;
  /** Pause between attempts, before any provider `retry-after` is applied. */
  backoffMs: number;
}

export const FAILOVER_DEFAULTS: FailoverLimits = {
  maxAttempts: 4,
  deadlineMs: 20_000,
  backoffMs: 500,
};

export const FAILOVER_SETTING_KEYS = {
  maxAttempts: "routing.max_attempts",
  deadlineMs: "routing.failover_deadline_ms",
  backoffMs: "routing.retry_backoff_ms",
} as const;

const MAX_ATTEMPTS_CEILING = 8;
const DEADLINE_CEILING = 120_000;
const BACKOFF_CEILING = 5_000;

function intSetting(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function failoverLimits(settings: Record<string, string | undefined> = {}): FailoverLimits {
  return {
    maxAttempts: intSetting(
      settings[FAILOVER_SETTING_KEYS.maxAttempts],
      FAILOVER_DEFAULTS.maxAttempts,
      1,
      MAX_ATTEMPTS_CEILING,
    ),
    deadlineMs: intSetting(
      settings[FAILOVER_SETTING_KEYS.deadlineMs],
      FAILOVER_DEFAULTS.deadlineMs,
      1_000,
      DEADLINE_CEILING,
    ),
    backoffMs: intSetting(
      settings[FAILOVER_SETTING_KEYS.backoffMs],
      FAILOVER_DEFAULTS.backoffMs,
      0,
      BACKOFF_CEILING,
    ),
  };
}

/**
 * A request can never spend more attempts than it has candidates, so a single eligible candidate
 * fails once and stops instead of retrying itself.
 */
export function attemptBudget(candidateCount: number, limits: FailoverLimits): number {
  if (candidateCount <= 0) return 0;
  return Math.max(1, Math.min(limits.maxAttempts, candidateCount));
}

/** Small deterministic PRNG (mulberry32): same seed, same fallback order. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Faults that cannot heal by retrying: the account lacks the licence, the model id is unknown, or
 * the provider refuses this caller. Those are remembered per model instead of burning an attempt
 * on every request. Anything else (5xx, rate limits, timeouts) stays transient.
 */
export function isDeterministicModelFailure(input: {
  providerStatus?: number | null;
  message?: string | null;
}): boolean {
  const status = input.providerStatus ?? 0;
  if ([400, 403, 404, 405, 410, 422].includes(status)) return true;
  return /licen[cs]e|agree|accept(?:able)? use|not found|unknown model|does not exist|not supported|no access|permission|unauthori[sz]ed|unsupported model/i.test(
    input.message ?? "",
  );
}

/** How long a deterministic model fault is remembered. */
export const MODEL_BLOCK_MS = 6 * 60 * 60 * 1000;

export type StopReason = "budget" | "deadline";

export interface AttemptState {
  attempts: number;
  budget: number;
  deadlineAt: number;
  now: number;
}

/** Whether another upstream call may start. `undefined` means yes. */
export function stopReason(state: AttemptState): StopReason | undefined {
  if (state.attempts >= state.budget) return "budget";
  if (state.now >= state.deadlineAt) return "deadline";
  return undefined;
}

export interface FailoverSummary {
  requestedModel: string;
  /** Attempts this request was allowed to spend. */
  budget: number;
  /** Candidates the pool held; a budget below this means an operator cap, not a missing fallback. */
  eligible?: number;
  tried: Array<{ providerName?: string; providerId: string; message?: string }>;
  stopReason?: StopReason;
  lastMessage?: string;
}

/** One sentence an operator can act on, instead of a bare upstream message. */
export function failoverMessage(summary: FailoverSummary): string {
  const { budget, tried, stopReason, lastMessage, requestedModel, eligible } = summary;
  const last = lastMessage ?? tried[tried.length - 1]?.message ?? "no upstream detail";
  if (tried.length <= 1 && budget <= 1) {
    if (eligible !== undefined && eligible > 1) {
      return `Failover is capped at ${budget} attempt (routing.max_attempts); the first of ${eligible} candidates for "${requestedModel}" failed: ${last}`;
    }
    return `The only eligible candidate for "${requestedModel}" failed: ${last}`;
  }
  const providers = [...new Set(tried.map((t) => t.providerName ?? t.providerId))];
  const scope = providers.length > 0 ? ` (tried ${providers.join(", ")})` : "";
  if (stopReason === "deadline") {
    return `Failover deadline reached after ${tried.length} attempt(s)${scope}: ${last}`;
  }
  return `All ${budget} eligible candidate(s) for "${requestedModel}" failed${scope}: ${last}`;
}
