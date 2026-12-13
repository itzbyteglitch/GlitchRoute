import { GatewayError, type CanonicalRequest, type CanonicalUsage } from "@glitchroute/shared";
import { estimateTokens } from "@glitchroute/protocols";
import type { ClientIdentity } from "../auth/client";
import { acquireSlot, addTokens, releaseSlot } from "../coordination";
import type { Env } from "../env";

/**
 * The quota lifecycle every protocol shares: reserve before the first provider request, reconcile
 * against the usage the provider reported afterwards, release the concurrency slot exactly once.
 *
 * A reservation covers the prompt *and* the output the caller asked for. Reserving only the prompt
 * lets a request with a large `max_tokens` pass a nearly exhausted quota and then spend far more
 * than was ever accounted for.
 */

/** Used when a request does not state an output bound, matching the executor's upstream default. */
export const DEFAULT_OUTPUT_ALLOWANCE = 2048;

export type SettlementOutcome =
  /** The provider answered; `usage` is reconciled against the reservation. */
  | "completed"
  /** No provider was contacted, so the reservation is refunded in full. */
  | "unused"
  /** The request started but produced no reliable usage: the reservation stands. */
  | "abandoned";

export interface QuotaReservation {
  reservedTokens: number;
  /** Idempotent: the first call decides, later calls are no-ops. */
  settle(usage: CanonicalUsage | null, outcome: SettlementOutcome): Promise<void>;
}

export async function reserveTokens(
  env: Env,
  identity: ClientIdentity,
  input: { promptTokens: number; outputAllowance?: number },
): Promise<QuotaReservation> {
  const reservedTokens = Math.max(0, input.promptTokens) + Math.max(0, input.outputAllowance ?? 0);
  const result = await acquireSlot(env, identity.key.id, {
    perMinute: identity.policy.max_requests_per_minute,
    perDay: identity.policy.max_requests_per_day,
    maxConcurrent: identity.policy.max_concurrent,
    tokensPerDay: identity.policy.max_tokens_per_day,
    estimatedTokens: reservedTokens,
  });
  if (!result.ok) {
    const message =
      result.reason === "concurrency"
        ? "Too many concurrent requests for this API key"
        : result.reason === "quota_exceeded"
          ? "This API key has exhausted its daily token quota"
          : "Rate limit exceeded for this API key";
    throw new GatewayError(
      result.reason === "quota_exceeded" ? "quota_exceeded" : "rate_limit",
      message,
      { details: { retryAfterSeconds: result.retryAfter } },
    );
  }

  let settled = false;
  return {
    reservedTokens,
    async settle(usage, outcome) {
      if (settled) return;
      settled = true;
      try {
        if (outcome === "unused") {
          await addTokens(env, identity.key.id, -reservedTokens);
        } else if (outcome === "completed" && usage) {
          const actual = usage.totalTokens > 0 ? usage.totalTokens : usage.promptTokens + usage.completionTokens;
          if (actual > 0) await addTokens(env, identity.key.id, actual - reservedTokens);
        }
        // "abandoned" keeps the reservation: the provider may have processed, and billed, the request.
      } finally {
        await releaseSlot(env, identity.key.id);
      }
    },
  };
}

export function reserveQuota(
  env: Env,
  identity: ClientIdentity,
  canonical: CanonicalRequest,
): Promise<QuotaReservation> {
  return reserveTokens(env, identity, {
    promptTokens: estimateTokens(canonical),
    outputAllowance: canonical.maxTokens ?? DEFAULT_OUTPUT_ALLOWANCE,
  });
}

/**
 * Settles once the stream ends or the client goes away. `settle` is idempotent, so a stream that
 * finishes normally and then closes does not release twice.
 */
export function settleOnStreamEnd(
  response: Response,
  settle: () => Promise<void>,
): Response {
  if (!response.body) {
    void settle();
    return response;
  }
  const reader = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        await settle();
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason);
      await settle();
    },
  });
  return new Response(stream, { status: response.status, headers: response.headers });
}
