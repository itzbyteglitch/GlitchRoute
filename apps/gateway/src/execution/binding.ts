import { GatewayError, type CanonicalRequest, type Candidate } from "@glitchroute/shared";
import type { Env } from "../env";

/**
 * Workers AI runs in-process through the `AI` binding, so there is no URL, no API key and no
 * per-IP quota. The binding speaks its own envelope (`{ response }`), which is normalised here into
 * the OpenAI shape the rest of the gateway already parses.
 */

export interface BindingDefinition {
  transport?: "http" | "binding";
  name: string;
}

export function usesBinding(definition: BindingDefinition): boolean {
  return definition.transport === "binding";
}

interface BindingUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

interface BindingOutput {
  response?: string;
  choices?: Array<{
    message?: { content?: string | null; reasoning?: string | null; tool_calls?: unknown[] };
    finish_reason?: string;
  }>;
  usage?: BindingUsage;
}

interface BindingRunner {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>;
}

function runner(env: Env): BindingRunner {
  const binding = env.AI as unknown as BindingRunner | undefined;
  if (!binding) {
    throw new GatewayError("provider_error", "Workers AI binding is not configured on this deployment", {
      retryable: false,
      providerStatus: 501,
    });
  }
  return binding;
}

function chatInputs(request: CanonicalRequest): Record<string, unknown> {
  return {
    messages: request.messages.map((message) => ({ role: message.role, content: message.content })),
    ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
    ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
    ...(request.topP !== undefined ? { top_p: request.topP } : {}),
    ...(request.stop ? { stop: request.stop } : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((tool) => ({
            type: "function",
            function: { name: tool.name, description: tool.description, parameters: tool.parameters },
          })),
        }
      : {}),
  };
}

function openAiBody(candidate: Candidate, output: BindingOutput) {
  const choice = output.choices?.[0];
  // Reasoning models (gpt-oss) spend the budget thinking and leave `content` null on a short
  // max_tokens; falling back to the reasoning trace keeps the reply readable instead of empty.
  const content = output.response ?? choice?.message?.content ?? choice?.message?.reasoning ?? "";
  const usage = output.usage ?? {};
  return {
    id: `chatcmpl_${crypto.randomUUID().replace(/-/g, "")}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: candidate.upstreamModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content,
          ...(choice?.message?.tool_calls ? { tool_calls: choice.message.tool_calls } : {}),
        },
        finish_reason: choice?.finish_reason ?? "stop",
      },
    ],
    usage: {
      prompt_tokens: usage.prompt_tokens ?? 0,
      completion_tokens: usage.completion_tokens ?? 0,
      total_tokens:
        usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
    },
  };
}

/** Workers AI streams `{response}` deltas; clients expect `{choices:[{delta}]}`. */
function normalizeStream(source: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = "";
  return source.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        buffer += decoder.decode(chunk, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          try {
            const parsed = JSON.parse(payload) as { response?: string; choices?: unknown[] };
            if (parsed.choices) {
              controller.enqueue(encoder.encode(`${line}\n\n`));
            } else if (typeof parsed.response === "string") {
              const chunk = { choices: [{ index: 0, delta: { content: parsed.response } }] };
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
            }
          } catch {
            // A partial or non-JSON frame is dropped rather than corrupting the client stream.
          }
        }
      },
      flush(controller) {
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      },
    }),
  );
}

export async function runOnBinding(
  env: Env,
  candidate: Candidate,
  request: CanonicalRequest,
): Promise<Response> {
  const ai = runner(env);
  try {
    if (request.stream) {
      const stream = (await ai.run(candidate.upstreamModel, {
        ...chatInputs(request),
        stream: true,
      })) as ReadableStream<Uint8Array>;
      return new Response(normalizeStream(stream), {
        status: 200,
        headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-store" },
      });
    }
    const output = (await ai.run(candidate.upstreamModel, chatInputs(request))) as BindingOutput;
    return new Response(JSON.stringify(openAiBody(candidate, output)), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Workers AI call failed";
    throw new GatewayError("provider_error", message.slice(0, 300), { providerStatus: 502, retryable: true });
  }
}

export async function embedOnBinding(
  env: Env,
  model: string,
  inputs: string[],
): Promise<{ vectors: number[][]; promptTokens: number }> {
  const ai = runner(env);
  const output = (await ai.run(model, { text: inputs })) as { data?: number[][] };
  const vectors = output.data ?? [];
  if (vectors.length === 0) {
    throw new GatewayError("provider_error", "Workers AI returned no embeddings", { providerStatus: 502 });
  }
  return { vectors, promptTokens: 0 };
}
