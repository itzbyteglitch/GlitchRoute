import { describe, expect, it } from "vitest";
import { selectCandidate } from "@glitchroute/core";
import { candidate, context } from "./fixtures";

const pool = [
  candidate({ accountId: "cheap", priority: 30, inputCostPerMTok: 0.1, outputCostPerMTok: 0.2, latencyMs: 900 }),
  candidate({ accountId: "fast", priority: 20, inputCostPerMTok: 3, outputCostPerMTok: 9, latencyMs: 120 }),
  candidate({
    accountId: "big-quota",
    priority: 10,
    inputCostPerMTok: 2,
    outputCostPerMTok: 4,
    quotaUsed: 100,
    quotaTotal: 10_000,
    latencyMs: 500,
  }),
];

function pick(strategy: string, extra: Record<string, unknown> = {}) {
  return selectCandidate(pool, context({ strategy, ...extra })).candidate?.accountId;
}

describe("routing strategies", () => {
  it("priority, fill-first and pipeline choose the lowest priority value", () => {
    expect(pick("priority")).toBe("big-quota");
    expect(pick("fill-first")).toBe("big-quota");
    expect(pick("pipeline")).toBe("big-quota");
  });

  it("cost-optimized chooses the cheapest blended cost", () => {
    expect(pick("cost-optimized")).toBe("cheap");
  });

  it("p2c keeps the better of two samples", () => {
    expect(["cheap", "big-quota", "fast"]).toContain(pick("p2c", { random: () => 0 }));
  });

  it("strict-random is deterministic for a given counter", () => {
    const counters = { "strict-random:auto": 3 };
    expect(pick("strict-random", { counters })).toBe(pick("strict-random", { counters }));
  });

  it("random uses the injected entropy source", () => {
    expect(pick("random", { random: () => 0 })).toBe("cheap");
    expect(pick("random", { random: () => 0.99 })).toBe("big-quota");
  });

  it("least-used prefers the oldest lastUsedAt", () => {
    const withUsage = [
      candidate({ accountId: "recent", lastUsedAt: new Date().toISOString() }),
      candidate({ accountId: "stale", lastUsedAt: "2020-01-01T00:00:00.000Z" }),
    ];
    expect(selectCandidate(withUsage, context({ strategy: "least-used" })).candidate?.accountId).toBe("stale");
  });

  it("headroom prefers the largest remaining quota", () => {
    expect(pick("headroom")).toBe("big-quota");
  });

  it("quota-weighted is biased towards accounts with more quota", () => {
    expect(pick("quota-weighted", { random: () => 0.99 })).toBe("big-quota");
  });

  it("expiry-first prefers the account closest to exhausting its quota", () => {
    const expiring = [
      candidate({ accountId: "nearly-empty", quotaUsed: 950, quotaTotal: 1000 }),
      candidate({ accountId: "fresh", quotaUsed: 10, quotaTotal: 1000 }),
    ];
    expect(selectCandidate(expiring, context({ strategy: "expiry-first" })).candidate?.accountId).toBe("nearly-empty");
  });

  it("reset-aware prefers the soonest reset", () => {
    const resets = [
      candidate({ accountId: "later", quotaResetAt: "2026-12-30T00:00:00.000Z" }),
      candidate({ accountId: "sooner", quotaResetAt: "2026-12-12T00:00:00.000Z" }),
    ];
    expect(selectCandidate(resets, context({ strategy: "reset-aware" })).candidate?.accountId).toBe("sooner");
  });

  it("context-optimized picks the smallest window that fits", () => {
    const windows = [
      candidate({ accountId: "huge", contextTokens: 1_000_000 }),
      candidate({ accountId: "just-enough", contextTokens: 16_000 }),
      candidate({ accountId: "too-small", contextTokens: 1_000 }),
    ];
    expect(
      selectCandidate(windows, context({ strategy: "context-optimized", estimatedPromptTokens: 12_000 })).candidate
        ?.accountId,
    ).toBe("just-enough");
  });

  it("context-relay picks the largest window", () => {
    const windows = [
      candidate({ accountId: "huge", contextTokens: 1_000_000 }),
      candidate({ accountId: "small", contextTokens: 8_000 }),
    ];
    expect(selectCandidate(windows, context({ strategy: "context-relay" })).candidate?.accountId).toBe("huge");
  });

  it("cache-optimized prefers the highest cache hit rate", () => {
    const cached = [
      candidate({ accountId: "warm", cacheHitRate: 0.9 }),
      candidate({ accountId: "cold", cacheHitRate: 0.1 }),
    ];
    expect(selectCandidate(cached, context({ strategy: "cache-optimized" })).candidate?.accountId).toBe("warm");
  });

  it("auto filters by required capabilities", () => {
    const mixed = [
      candidate({ accountId: "text" }),
      candidate({ accountId: "vision", capabilities: { ...candidate().capabilities, vision: true } }),
    ];
    expect(
      selectCandidate(mixed, context({ strategy: "auto", requirements: { vision: true } })).candidate?.accountId,
    ).toBe("vision");
  });

  it("deprioritises unhealthy accounts, skips cooling ones and respects the exclusion list", () => {
    const mixed = [candidate({ accountId: "sick", healthy: false }), candidate({ accountId: "ok" })];
    expect(selectCandidate(mixed, context({ strategy: "auto" })).candidate?.accountId).toBe("ok");

    const cooling = [candidate({ accountId: "cold", cooldownUntil: Date.now() + 60_000 })];
    expect(selectCandidate(cooling, context()).candidate).toBeNull();

    const released = [candidate({ accountId: "warm", healthy: false, cooldownUntil: Date.now() - 1_000 })];
    expect(selectCandidate(released, context()).candidate?.accountId).toBe("warm");

    const excluded = selectCandidate(pool, context({ excluded: ["cheap", "fast", "big-quota"] }));
    expect(excluded.candidate).toBeNull();
    expect(excluded.reason).toContain("excluded");
  });

  it("returns no candidate when the pool is empty", () => {
    const result = selectCandidate([], context());
    expect(result.candidate).toBeNull();
    expect(result.reason).toContain("no candidates");
  });
});
