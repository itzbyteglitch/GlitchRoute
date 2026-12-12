import { describe, expect, it } from "vitest";
import {
  FAILOVER_DEFAULTS,
  MAX_CANDIDATES_PER_REQUEST,
  MODEL_BLOCK_MS,
  classifyFailure,
  isDeterministicModelFailure,
  attemptBudget,
  failoverLimits,
  failoverMessage,
  seededRandom,
  selectCandidate,
  stopReason,
} from "@glitchroute/core";
import { candidate, context } from "./fixtures";

describe("failover limits", () => {
  it("uses the defaults when nothing is configured", () => {
    expect(failoverLimits({})).toEqual(FAILOVER_DEFAULTS);
  });

  it("reads operator settings and clamps them to sane bounds", () => {
    const tuned = failoverLimits({
      "routing.max_attempts": "3",
      "routing.failover_deadline_ms": "8000",
      "routing.retry_backoff_ms": "0",
    });
    expect(tuned).toEqual({ maxAttempts: 3, deadlineMs: 8000, backoffMs: 0 });

    const absurd = failoverLimits({
      "routing.max_attempts": "999",
      "routing.failover_deadline_ms": "10",
      "routing.retry_backoff_ms": "999999",
    });
    expect(absurd.maxAttempts).toBe(32);
    expect(absurd.deadlineMs).toBe(1000);
    expect(absurd.backoffMs).toBe(5000);
  });

  it("ignores values that are not numbers", () => {
    expect(failoverLimits({ "routing.max_attempts": "many" })).toEqual(FAILOVER_DEFAULTS);
  });

  it("walks the whole pool once by default", () => {
    const limits = failoverLimits({});
    expect(attemptBudget(1, limits)).toBe(1);
    expect(attemptBudget(3, limits)).toBe(3);
    expect(attemptBudget(10, limits)).toBe(10);
    expect(attemptBudget(0, limits)).toBe(0);
    expect(attemptBudget(500, limits)).toBe(MAX_CANDIDATES_PER_REQUEST);
  });

  it("honours an operator cap below the pool size", () => {
    const limits = failoverLimits({ "routing.max_attempts": "2" });
    expect(attemptBudget(10, limits)).toBe(2);
    expect(attemptBudget(1, limits)).toBe(1);
  });

  it("stops on budget and on the deadline", () => {
    expect(stopReason({ attempts: 1, budget: 2, deadlineAt: 1000, now: 10 })).toBeUndefined();
    expect(stopReason({ attempts: 2, budget: 2, deadlineAt: 1000, now: 10 })).toBe("budget");
    expect(stopReason({ attempts: 1, budget: 2, deadlineAt: 1000, now: 1000 })).toBe("deadline");
  });
});

describe("deterministic model faults", () => {
  it("recognises faults that cannot heal by retrying", () => {
    expect(
      isDeterministicModelFailure({
        message: "Prior to using this model, you must submit the prompt 'agree'",
      }),
    ).toBe(true);
    expect(isDeterministicModelFailure({ message: "model not found" })).toBe(true);
    expect(isDeterministicModelFailure({ providerStatus: 404 })).toBe(true);
    expect(isDeterministicModelFailure({ providerStatus: 422, message: "bad field" })).toBe(true);
  });

  it("keeps transient failures transient", () => {
    expect(isDeterministicModelFailure({ providerStatus: 500, message: "internal error" })).toBe(false);
    expect(isDeterministicModelFailure({ providerStatus: 429, message: "slow down" })).toBe(false);
    expect(isDeterministicModelFailure({ message: "connection reset" })).toBe(false);
  });

  it("blocks for six hours", () => {
    expect(MODEL_BLOCK_MS).toBe(6 * 60 * 60 * 1000);
  });
});

describe("failure scope", () => {
  it("keeps an account when only one model is rate limited upstream", () => {
    expect(
      classifyFailure({
        providerStatus: 429,
        message:
          "google/gemma-4-26b-a4b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits",
      }),
    ).toBe("model");
  });

  it("cools the account for a plain rate limit", () => {
    expect(classifyFailure({ providerStatus: 429, message: "Rate limit exceeded" })).toBe("account");
    expect(classifyFailure({ providerStatus: 429, message: "slow down" })).toBe("account");
  });

  it("splits credentials from per-model permissions on 403", () => {
    expect(classifyFailure({ providerStatus: 403, message: "Invalid API key provided" })).toBe("account");
    expect(classifyFailure({ providerStatus: 403, message: "Model not available for your organisation" })).toBe(
      "model",
    );
  });

  it("stops on a payload every provider would reject", () => {
    expect(classifyFailure({ providerStatus: 400, message: "Invalid JSON body: unexpected token" })).toBe(
      "request",
    );
  });

  it("treats a model-specific 400 as a model fault", () => {
    expect(classifyFailure({ providerStatus: 400, message: "max_tokens exceeds model limit" })).toBe("model");
  });

  it("treats timeouts and network errors as account faults", () => {
    expect(classifyFailure({ message: "Provider request timed out" })).toBe("account");
    expect(classifyFailure({ message: "fetch failed: ECONNRESET" })).toBe("account");
  });
});

describe("blocked models", () => {
  it("skips a model that is known unusable on that account", () => {
    const pool = [
      candidate({ accountId: "a", modelBlockedUntil: Date.now() + 60_000 }),
      candidate({ accountId: "b" }),
    ];
    expect(selectCandidate(pool, context({ strategy: "priority" })).candidate?.accountId).toBe("b");
  });

  it("offers the model again once the block expires", () => {
    const pool = [candidate({ accountId: "a", modelBlockedUntil: Date.now() - 1 })];
    expect(selectCandidate(pool, context({ strategy: "priority" })).candidate?.accountId).toBe("a");
  });
});

describe("failover messages", () => {
  it("says plainly when there was nothing to fall back to", () => {
    const message = failoverMessage({
      requestedModel: "auto",
      budget: 1,
      tried: [{ providerId: "p1", providerName: "Pollinations", message: "cap reached" }],
      lastMessage: "cap reached",
    });
    expect(message).toContain('The only eligible candidate for "auto" failed');
    expect(message).toContain("cap reached");
  });

  it("lists the providers it tried when the pool is exhausted", () => {
    const message = failoverMessage({
      requestedModel: "auto",
      budget: 2,
      tried: [
        { providerId: "p1", providerName: "Pollinations", message: "cap reached" },
        { providerId: "p2", providerName: "Workers AI", message: "licence required" },
      ],
      stopReason: "budget",
      lastMessage: "licence required",
    });
    expect(message).toContain("All 2 eligible candidate(s)");
    expect(message).toContain("Pollinations, Workers AI");
    expect(message).toContain("licence required");
  });

  it("distinguishes an operator cap from a missing fallback", () => {
    const message = failoverMessage({
      requestedModel: "auto",
      budget: 1,
      eligible: 5,
      tried: [{ providerId: "p1", providerName: "Pollinations", message: "cap reached" }],
      lastMessage: "cap reached",
    });
    expect(message).toContain("Failover is capped at 1 attempt");
    expect(message).toContain("first of 5 candidates");
  });

  it("explains a deadline stop", () => {
    const message = failoverMessage({
      requestedModel: "auto",
      budget: 4,
      tried: [{ providerId: "p1", message: "timeout" }],
      stopReason: "deadline",
      lastMessage: "timeout",
    });
    expect(message).toContain("Failover deadline reached");
  });
});

describe("deterministic ordering", () => {
  it("replays the same fallback order for the same seed", () => {
    const pool = [
      candidate({ accountId: "a", priority: 1 }),
      candidate({ accountId: "b", priority: 2 }),
      candidate({ accountId: "c", priority: 3 }),
    ];
    const order = (seed: number) => {
      const random = seededRandom(seed);
      const seen: string[] = [];
      const excluded: string[] = [];
      for (let i = 0; i < 3; i++) {
        const picked = selectCandidate(pool, context({ strategy: "weighted", random, excluded })).candidate;
        if (!picked) break;
        seen.push(picked.accountId);
        excluded.push(picked.accountId);
      }
      return seen;
    };
    expect(order(42)).toEqual(order(42));
    expect(order(42)).not.toEqual(order(7));
  });
});

describe("eligible candidate selection", () => {
  it("skips accounts whose quota is spent", () => {
    const pool = [
      candidate({ accountId: "spent", quotaUsed: 100, quotaTotal: 100, priority: 1 }),
      candidate({ accountId: "room", quotaUsed: 1, quotaTotal: 100, priority: 5 }),
    ];
    expect(selectCandidate(pool, context({ strategy: "priority" })).candidate?.accountId).toBe("room");
  });

  it("prefers a working account over a cheap one that keeps failing", () => {
    const pool = [
      candidate({
        accountId: "flaky",
        inputCostPerMTok: 0.01,
        outputCostPerMTok: 0.01,
        successRate: 0.3,
        samples: 20,
      }),
      candidate({
        accountId: "steady",
        inputCostPerMTok: 1,
        outputCostPerMTok: 1,
        successRate: 1,
        samples: 20,
      }),
    ];
    expect(selectCandidate(pool, context({ strategy: "auto" })).candidate?.accountId).toBe("steady");
  });

  it("does not treat an unknown price as free", () => {
    const pool = [
      candidate({ accountId: "unknown", inputCostPerMTok: 0, outputCostPerMTok: 0, pricingKnown: false }),
      candidate({ accountId: "paid", inputCostPerMTok: 1, outputCostPerMTok: 1, pricingKnown: true }),
    ];
    expect(selectCandidate(pool, context({ strategy: "cost-optimized" })).candidate?.accountId).toBe("paid");
  });

  it("keeps a free-only route off paid and unknown-price candidates", () => {
    const pool = [
      candidate({ accountId: "paid", freeTier: false, freeConfidence: "verified" }),
      candidate({ accountId: "unknown", freeTier: null, freeConfidence: "unknown" }),
      candidate({ accountId: "free", freeTier: true, freeConfidence: "verified" }),
    ];
    const result = selectCandidate(pool, context({ strategy: "auto", freeOnly: true }));
    expect(result.candidate?.accountId).toBe("free");
    expect(result.eligible).toBe(1);
  });

  it("returns no candidate when a free-only route has no free option left", () => {
    const pool = [candidate({ accountId: "paid", freeTier: false, freeConfidence: "verified" })];
    const result = selectCandidate(pool, context({ strategy: "auto", freeOnly: true }));
    expect(result.candidate).toBeNull();
    expect(result.reason).toContain("never falls back to a paid");
  });
});
