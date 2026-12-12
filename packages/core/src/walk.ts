import type { Candidate, RoutingContext } from "@glitchroute/shared";
import {
  attemptBudget,
  candidateKey,
  stopReason,
  type FailoverLimits,
  type FailureScope,
  type StopReason,
} from "./failover";
import { selectCandidate } from "./strategies";

/**
 * The failover walk: one pass over the candidate pool, one attempt per model-and-account pair.
 *
 * The unit of failover is a candidate, not a provider. A provider that exposes six models offers
 * six chances, and an account that fails for a quota reason takes only its own models out of the
 * pool. Keeping this state machine out of the Worker makes the ordering, the deduplication and the
 * stop conditions testable without a database.
 */
export type WalkStop = StopReason | "exhausted" | "request" | "empty" | "done";

export interface FailoverWalkInput {
  candidates: Candidate[];
  context: Omit<RoutingContext, "excluded" | "excludedModels" | "attempted">;
  limits: FailoverLimits;
  startedAt: number;
}

export class FailoverWalk {
  private readonly candidates: Candidate[];
  private readonly context: FailoverWalkInput["context"];
  private readonly limits: FailoverLimits;
  private readonly startedAt: number;
  private excluded: string[] = [];
  private excludedModels: string[] = [];
  private attempted: string[] = [];
  private attempts = 0;
  private skips = 0;
  private stopped?: WalkStop;
  private lastReason?: string;

  constructor(input: FailoverWalkInput) {
    this.candidates = input.candidates;
    this.context = input.context;
    this.limits = input.limits;
    this.startedAt = input.startedAt;
  }

  get attemptLimit(): number {
    return attemptBudget(this.candidates.length, this.limits);
  }

  get attemptCount(): number {
    return this.attempts;
  }

  get attemptedKeys(): string[] {
    return [...this.attempted];
  }

  get stop(): WalkStop | undefined {
    return this.stopped;
  }

  get reason(): string | undefined {
    return this.lastReason;
  }

  get done(): boolean {
    return this.stopped !== undefined;
  }

  /** The next candidate to call, or null when the walk is over. */
  next(now = Date.now()): Candidate | null {
    if (this.done) return null;
    if (this.skips > this.candidates.length) {
      this.stopped = "empty";
      return null;
    }
    if (this.attempts > 0) {
      const stop = stopReason({
        attempts: this.attempts,
        budget: this.attemptLimit,
        deadlineAt: this.startedAt + this.limits.deadlineMs,
        now,
      });
      if (stop) {
        this.stopped = stop;
        return null;
      }
    }
    const selection = selectCandidate(this.candidates, {
      ...this.context,
      excluded: this.excluded,
      excludedModels: this.excludedModels,
      attempted: this.attempted,
    });
    if (!selection.candidate) {
      this.stopped = this.attempts === 0 ? "empty" : "exhausted";
      this.lastReason = selection.reason;
      return null;
    }
    return selection.candidate;
  }

  /** Call immediately before the upstream request, so a candidate can never be called twice. */
  markAttempt(candidate: Candidate): void {
    this.attempted.push(candidateKey(candidate));
    this.attempts++;
  }

  /** The candidate was unusable before any call (missing row, cooldown): a skip, not an attempt. */
  markSkip(candidate: Candidate): void {
    this.excluded.push(candidate.accountId);
    this.skips++;
  }

  recordFailure(candidate: Candidate, scope: FailureScope): void {
    if (scope === "request") {
      this.stopped = "request";
      return;
    }
    if (scope === "account") this.excluded.push(candidate.accountId);
    else this.excludedModels.push(candidateKey(candidate));
  }

  recordSuccess(): void {
    this.stopped = "done";
  }
}
