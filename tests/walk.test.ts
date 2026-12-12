import { describe, expect, it } from "vitest";
import { FailoverWalk } from "@glitchroute/core";
import type { Candidate } from "@glitchroute/shared";
import { candidate, context } from "./fixtures";

const limits = { maxAttempts: 0, deadlineMs: 20_000, backoffMs: 500 };

function walk(pool: Candidate[], overrides: Record<string, unknown> = {}) {
  return new FailoverWalk({
    candidates: pool,
    limits,
    startedAt: Date.now(),
    context: { ...context({ strategy: "priority" }), ...overrides } as never,
  });
}

/** Drain the walk, failing every candidate with the given scope. */
function drain(w: FailoverWalk, scope: "model" | "account" | "request" = "model") {
  const seen: string[] = [];
  for (;;) {
    const next = w.next();
    if (!next) break;
    w.markAttempt(next);
    seen.push(`${next.providerId}/${next.accountId}/${next.upstreamModel}`);
    w.recordFailure(next, scope);
  }
  return seen;
}

describe("failover walks every model, not every provider", () => {
  const sameProvider = [
    candidate({ providerId: "p1", accountId: "a1", upstreamModel: "m1", priority: 1 }),
    candidate({ providerId: "p1", accountId: "a1", upstreamModel: "m2", priority: 2 }),
    candidate({ providerId: "p1", accountId: "a1", upstreamModel: "m3", priority: 3 }),
    candidate({ providerId: "p2", accountId: "a2", upstreamModel: "m9", priority: 9 }),
  ];

  it("tries the next model on the same account before leaving the provider", () => {
    const seen = drain(walk(sameProvider));
    expect(seen).toEqual(["p1/a1/m1", "p1/a1/m2", "p1/a1/m3", "p2/a2/m9"]);
  });

  it("keeps the other models of a provider in the pool when one model fails", () => {
    const w = walk(sameProvider);
    const first = w.next()!;
    w.markAttempt(first);
    w.recordFailure(first, "model");
    expect(w.next()?.upstreamModel).toBe("m2");
  });

  it("drops only the failing account's models on an account fault", () => {
    const pool = [
      candidate({ providerId: "p1", accountId: "a1", upstreamModel: "m1", priority: 1 }),
      candidate({ providerId: "p1", accountId: "a2", upstreamModel: "m1", priority: 2 }),
      candidate({ providerId: "p2", accountId: "a3", upstreamModel: "m9", priority: 3 }),
    ];
    const w = walk(pool);
    const first = w.next()!;
    w.markAttempt(first);
    w.recordFailure(first, "account");
    expect(w.next()).toMatchObject({ providerId: "p1", accountId: "a2", upstreamModel: "m1" });
  });

  it("exhausts the whole pool and reports why", () => {
    const seen = drain(walk(sameProvider));
    expect(seen).toHaveLength(4);
  });

  it("stops at the first request-level rejection instead of burning the pool", () => {
    const seen = drain(walk(sameProvider), "request");
    expect(seen).toEqual(["p1/a1/m1"]);
  });

  it("never attempts the same candidate twice", () => {
    const seen = drain(walk(sameProvider));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("honours an operator cap without retrying one candidate", () => {
    const w = new FailoverWalk({
      candidates: sameProvider,
      limits: { ...limits, maxAttempts: 2 },
      startedAt: Date.now(),
      context: context({ strategy: "priority" }) as never,
    });
    expect(drain(w)).toHaveLength(2);
  });

  it("stops on the deadline", () => {
    const w = walk(sameProvider);
    const first = w.next()!;
    w.markAttempt(first);
    w.recordFailure(first, "model");
    expect(w.next(Date.now() + 60_000)).toBeNull();
    expect(w.stop).toBe("deadline");
  });
});

describe("failover walks respect route restrictions", () => {
  const mixed = [
    candidate({
      providerId: "paid",
      accountId: "pa",
      upstreamModel: "gpt-paid",
      priority: 1,
      freeTier: false,
      freeConfidence: "verified",
    }),
    candidate({
      providerId: "free",
      accountId: "fa",
      upstreamModel: "free-model",
      priority: 5,
      freeTier: true,
      freeConfidence: "verified",
    }),
    candidate({
      providerId: "unknown",
      accountId: "ua",
      upstreamModel: "unknown-price",
      priority: 2,
      freeTier: null,
      freeConfidence: "unknown",
    }),
  ];

  it("never leaves a free-only route for a paid or unknown-price model", () => {
    const seen = drain(walk(mixed, { freeOnly: true }));
    expect(seen).toEqual(["free/fa/free-model"]);
  });

  it("skips models that are blocked or cooling down", () => {
    const pool = [
      candidate({
        providerId: "p1",
        accountId: "a1",
        upstreamModel: "blocked",
        priority: 1,
        modelBlockedUntil: Date.now() + 60_000,
      }),
      candidate({
        providerId: "p1",
        accountId: "a1",
        upstreamModel: "cooling",
        priority: 2,
        cooldownUntil: Date.now() + 60_000,
      }),
      candidate({
        providerId: "p1",
        accountId: "a1",
        upstreamModel: "quota-spent",
        priority: 3,
        quotaUsed: 100,
        quotaTotal: 100,
      }),
      candidate({
        providerId: "p1",
        accountId: "a1",
        upstreamModel: "dead-account",
        priority: 4,
        healthy: false,
        consecutiveFailures: 4,
      }),
      candidate({ providerId: "p1", accountId: "a1", upstreamModel: "usable", priority: 5 }),
    ];
    expect(drain(walk(pool))).toEqual(["p1/a1/usable"]);
  });

  it("skips a candidate the walk already attempted even if it is still eligible", () => {
    const pool = [candidate({ providerId: "p1", accountId: "a1", upstreamModel: "only" })];
    const w = walk(pool);
    const first = w.next()!;
    w.markAttempt(first);
    expect(w.next()).toBeNull();
    expect(w.stop).toBeDefined();
    expect(w.attemptCount).toBe(1);
  });
});
