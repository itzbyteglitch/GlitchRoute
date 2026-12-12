import { describe, expect, it } from "vitest";
import { selectCandidate } from "../packages/core/src/strategies";
import { isRetryableStatus } from "../packages/core/src/retry";
import { GatewayError } from "../packages/shared/src/errors";
import { candidate } from "./fixtures";
import { isAccountLevelFailure, rateLimitCooldown } from "../apps/gateway/src/execution/executor";

const response = (status: number, headers: Record<string, string> = {}) =>
  new Response("", { status, headers });

describe("rateLimitCooldown", () => {
  it("honours retry-after, capped at a minute", () => {
    expect(rateLimitCooldown(response(429, { "retry-after": "5" }))).toBe(5_000);
    expect(rateLimitCooldown(response(429, { "retry-after": "600" }))).toBe(60_000);
  });

  it("cools a plain rate limit briefly", () => {
    expect(rateLimitCooldown(response(429))).toBe(10_000);
  });

  it("cools a per-day cap for a quarter of an hour", () => {
    const body = "Free limit reached: 100 replies a day per IP. It resets at 00:00 UTC.";
    expect(rateLimitCooldown(response(429), body)).toBe(900_000);
  });

  it("treats a payment cap as a long wait", () => {
    expect(rateLimitCooldown(response(402))).toBe(300_000);
  });
});

describe("provider quota caps", () => {
  it("fails over to another account instead of surfacing the cap", () => {
    expect(isRetryableStatus(402)).toBe(true);
    expect(isRetryableStatus(429)).toBe(true);
    expect(isRetryableStatus(400)).toBe(false);
  });
});

describe("model-level failures", () => {
  it("keeps the account in the pool and drops only the failing model", () => {
    const pool = [
      candidate({ accountId: "ai", upstreamModel: "gated-model", priority: 1 }),
      candidate({ accountId: "ai", upstreamModel: "good-model", priority: 5 }),
    ];
    const result = selectCandidate(pool, {
      strategy: "priority",
      requestedModel: "auto",
      stream: false,
      requirements: {},
      random: () => 0,
      counters: {},
      excluded: [],
      excludedModels: ["provider-a:ai:gated-model"],
      estimatedPromptTokens: 10,
    });
    expect(result.candidate?.upstreamModel).toBe("good-model");
  });

  it("classifies account faults apart from model faults", () => {
    expect(isAccountLevelFailure(new GatewayError("quota_exceeded", "cap", { providerStatus: 402 }))).toBe(true);
    expect(isAccountLevelFailure(new GatewayError("provider_error", "Provider request timed out"))).toBe(true);
    expect(
      isAccountLevelFailure(
        new GatewayError("provider_error", "you must submit the prompt 'agree' to use this model"),
      ),
    ).toBe(false);
  });
});
