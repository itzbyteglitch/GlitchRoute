import { GatewayError } from "@glitchroute/shared";
import type { ClientIdentity } from "../auth/client";
import { acquireSlot, releaseSlot } from "../coordination";
import type { Env } from "../env";

export interface SlotLease {
  release: () => Promise<void>;
}

/** Atomically reserves a request slot for the key (rate limits, concurrency, token budget). */
export async function reserveSlot(
  env: Env,
  identity: ClientIdentity,
  estimatedTokens: number,
): Promise<SlotLease> {
  const result = await acquireSlot(env, identity.key.id, {
    perMinute: identity.policy.max_requests_per_minute,
    perDay: identity.policy.max_requests_per_day,
    maxConcurrent: identity.policy.max_concurrent,
    tokensPerDay: identity.policy.max_tokens_per_day,
    estimatedTokens,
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
  let released = false;
  return {
    release: async () => {
      if (released) return;
      released = true;
      await releaseSlot(env, identity.key.id);
    },
  };
}

/** Releases the slot when a streaming response finishes or is cancelled. */
export function releaseOnStreamEnd(response: Response, release: () => Promise<void>): Response {
  if (!response.body) {
    void release();
    return response;
  }
  const reader = response.body.getReader();
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await reader.read();
      if (done) {
        controller.close();
        await release();
        return;
      }
      controller.enqueue(value);
    },
    async cancel(reason) {
      await reader.cancel(reason);
      await release();
    },
  });
  return new Response(stream, {
    status: response.status,
    headers: response.headers,
  });
}
