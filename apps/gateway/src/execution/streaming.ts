import type { CanonicalUsage, Protocol } from "@glitchroute/shared";
import { ClientStreamEncoder, parseUpstreamEvent } from "@glitchroute/protocols";
import type { Candidate } from "@glitchroute/shared";
import { markAccountUsed, recordLog, recordUsage, touchApiKey, upsertHealth } from "@glitchroute/storage";
import type { Env, RequestContext } from "../env";
import type { ClientIdentity } from "../auth/client";

export interface StreamingInput {
  env: Env;
  ctx: RequestContext;
  upstream: Response;
  candidate: Candidate;
  protocol: Protocol;
  upstreamProtocol: Protocol;
  requestedModel: string;
  identity: ClientIdentity;
  started: number;
  attempts: number;
  cost: (usage: CanonicalUsage) => number;
  /** Called once the upstream stream ends, so the caller can reconcile the token reservation. */
  onUsage?: (usage: CanonicalUsage) => void | Promise<void>;
}

function normalizeFinish(reason: string): string {
  switch (reason) {
    case "max_tokens":
    case "MAX_TOKENS":
    case "length":
      return "length";
    case "tool_use":
    case "tool_calls":
      return "tool_calls";
    default:
      return "stop";
  }
}

/** Streams an upstream SSE body to the client, translating between protocols. */
export function streamingResponse(input: StreamingInput): Response {
  const { env, ctx, upstream, candidate, protocol, upstreamProtocol, requestedModel, identity, started } = input;
  const id = `chatcmpl_${crypto.randomUUID().replace(/-/g, "")}`;
  const encoder = new ClientStreamEncoder(protocol, requestedModel, id);
  const decoder = new TextDecoder();
  let buffer = "";
  let finishReason = "stop";
  let usage: CanonicalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };

  async function finalize() {
    const latency = Date.now() - started;
    await Promise.all([
      markAccountUsed(env.DB, candidate.accountId, latency),
      upsertHealth(env.DB, {
        providerId: candidate.providerId,
        accountId: candidate.accountId,
        ok: true,
        latencyMs: latency,
      }),
      recordUsage(env.DB, {
        requestId: ctx.requestId,
        keyId: identity.key.id,
        providerId: candidate.providerId,
        accountId: candidate.accountId,
        model: requestedModel,
        resolvedModel: candidate.upstreamModel,
        status: 200,
        latencyMs: latency,
        promptTokens: usage.promptTokens,
        completionTokens: usage.completionTokens,
        costUsd: input.cost(usage),
        errorCategory: null,
      }),
      recordLog(env.DB, {
        requestId: ctx.requestId,
        keyId: identity.key.id,
        model: requestedModel,
        resolvedModel: candidate.upstreamModel,
        providerId: candidate.providerId,
        accountId: candidate.accountId,
        protocol,
        stream: true,
        status: 200,
        latencyMs: latency,
        attempts: input.attempts,
        fallbackFrom: null,
        errorCategory: null,
        message: null,
      }),
      touchApiKey(env.DB, identity.key.id),
    ]);
  }

  // pipeThrough keeps the body inside the runtime's streaming pipeline; a hand-rolled
  // ReadableStream with an async pull() makes the runtime report "code had hung".
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    start(controller) {
      for (const chunk of encoder.start()) controller.enqueue(chunk);
    },
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, { stream: true });
      const lastBreak = buffer.lastIndexOf("\n\n");
      if (lastBreak >= 0) {
        const complete = buffer.slice(0, lastBreak + 2);
        buffer = buffer.slice(lastBreak + 2);
        emit(complete, controller, false);
      }
    },
    async flush(controller) {
      buffer += decoder.decode();
      emit(buffer, controller, true);
      buffer = "";
      for (const chunk of encoder.end(finishReason, usage)) controller.enqueue(chunk);
      await finalize();
      await input.onUsage?.(usage);
    },
  });

  const body = (upstream.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() })).pipeThrough(transform);

  function emit(raw: string, controller: TransformStreamDefaultController<Uint8Array>, final: boolean) {
    const blocks = raw.split("\n\n");
    if (!final) blocks.pop();
    for (const block of blocks) {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        const parsed = parseUpstreamEvent(upstreamProtocol, data);
        if (parsed.delta?.usage) {
          usage = {
            promptTokens: parsed.delta.usage.promptTokens ?? usage.promptTokens,
            completionTokens: parsed.delta.usage.completionTokens ?? usage.completionTokens,
            totalTokens:
              parsed.delta.usage.totalTokens ?? usage.promptTokens + usage.completionTokens,
          };
        }
        if (parsed.delta?.finishReason) finishReason = normalizeFinish(parsed.delta.finishReason);
        // A delta that only carries finish_reason/usage is re-emitted by encoder.end(); pushing it
        // here would duplicate the terminal chunk.
        if (parsed.delta && !parsed.done) {
          const { text, toolCall, error } = parsed.delta;
          if (text || toolCall || error) {
            for (const chunk of encoder.push(parsed.delta)) controller.enqueue(chunk);
          }
        }
      }
    }
  }

  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-request-id": ctx.requestId,
      "x-glitchroute-provider": candidate.providerId,
      "x-glitchroute-model": candidate.upstreamModel,
      "access-control-allow-origin": "*",
    },
  });
}
