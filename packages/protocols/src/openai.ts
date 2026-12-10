import {
  asObject,
  GatewayError,
  type CanonicalMessage,
  type CanonicalRequest,
  type CanonicalResponse,
} from "@glitchroute/shared";
import { inferRequirements, normalizeRole, textOf } from "./normalizer";

const KNOWN_KEYS = new Set([
  "model",
  "messages",
  "stream",
  "temperature",
  "top_p",
  "max_tokens",
  "max_completion_tokens",
  "stop",
  "tools",
  "tool_choice",
  "response_format",
  "seed",
  "user",
  "metadata",
  "n",
  "stream_options",
  "parallel_tool_calls",
  "presence_penalty",
  "frequency_penalty",
  "logit_bias",
  "logprobs",
  "top_logprobs",
]);

export function parseOpenAiChat(body: unknown): CanonicalRequest {
  const obj = asObject(body);
  if (!Array.isArray(obj.messages) || obj.messages.length === 0) {
    throw GatewayError.badRequest('"messages" must be a non-empty array');
  }
  const messages: CanonicalMessage[] = obj.messages.map((raw, index) => {
    const msg = asObject(raw, `messages[${index}]`);
    const content = msg.content;
    if (typeof content !== "string" && !Array.isArray(content)) {
      if (content == null) {
        // Assistant messages with only tool calls carry no content.
      } else {
        throw GatewayError.badRequest(`messages[${index}].content must be a string or array`);
      }
    }
    const toolCalls = Array.isArray(msg.tool_calls)
      ? msg.tool_calls.map((tc) => {
          const call = asObject(tc, "tool_call");
          const fn = asObject(call.function, "tool_call.function");
          return {
            id: String(call.id ?? ""),
            name: String(fn.name ?? ""),
            arguments:
              typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          };
        })
      : undefined;
    return {
      role: normalizeRole(msg.role),
      content: Array.isArray(content)
        ? content.map((part) => {
            const p = asObject(part, "content part");
            if (p.type === "image_url") {
              const url = typeof p.image_url === "string" ? p.image_url : String((p.image_url as { url?: string })?.url ?? "");
              const [meta = "", data = ""] = url.startsWith("data:") ? url.slice(5).split(",") : ["", url];
              return { type: "image" as const, data: data ?? "", mimeType: meta.split(";")[0] ?? "image/png" };
            }
            return { type: "text" as const, text: String(p.text ?? "") };
          })
        : textOf(content),
      name: typeof msg.name === "string" ? msg.name : undefined,
      toolCallId: typeof msg.tool_call_id === "string" ? msg.tool_call_id : undefined,
      toolCalls,
    };
  });

  const tools = Array.isArray(obj.tools)
    ? obj.tools.map((t) => {
        const tool = asObject(t, "tool");
        const fn = asObject(tool.function, "tool.function");
        return {
          name: String(fn.name ?? ""),
          description: typeof fn.description === "string" ? fn.description : undefined,
          parameters: fn.parameters ?? { type: "object", properties: {} },
        };
      })
    : undefined;

  const maxTokens =
    typeof obj.max_tokens === "number"
      ? obj.max_tokens
      : typeof obj.max_completion_tokens === "number"
        ? obj.max_completion_tokens
        : undefined;

  const passthrough: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (!KNOWN_KEYS.has(key)) passthrough[key] = value;
  }

  const request: CanonicalRequest = {
    model: typeof obj.model === "string" ? obj.model : "auto",
    messages,
    stream: obj.stream === true,
    temperature: typeof obj.temperature === "number" ? obj.temperature : undefined,
    topP: typeof obj.top_p === "number" ? obj.top_p : undefined,
    maxTokens,
    stop: Array.isArray(obj.stop) ? obj.stop.map(String) : typeof obj.stop === "string" ? [obj.stop] : undefined,
    tools,
    toolChoice: obj.tool_choice,
    responseFormat: obj.response_format,
    seed: typeof obj.seed === "number" ? obj.seed : undefined,
    user: typeof obj.user === "string" ? obj.user : undefined,
    metadata: obj.metadata as Record<string, unknown> | undefined,
    passthrough,
    requirements: {},
  };
  request.requirements = inferRequirements(request);
  return request;
}


export function toOpenAiResponse(response: CanonicalResponse, requestedModel: string) {
  return {
    id: response.id,
    object: "chat.completion",
    created: response.created,
    model: requestedModel,
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content: response.content || null,
          ...(response.toolCalls.length > 0
            ? {
                tool_calls: response.toolCalls.map((tc) => ({
                  id: tc.id,
                  type: "function",
                  function: { name: tc.name, arguments: tc.arguments },
                })),
              }
            : {}),
        },
        finish_reason: response.finishReason,
        logprobs: null,
      },
    ],
    usage: {
      prompt_tokens: response.usage.promptTokens,
      completion_tokens: response.usage.completionTokens,
      total_tokens: response.usage.totalTokens,
    },
  };
}

export function toOpenAiModels(models: Array<{ id: string; created: number; ownedBy: string }>) {
  return {
    object: "list",
    data: models.map((m) => ({
      id: m.id,
      object: "model",
      created: m.created,
      owned_by: m.ownedBy,
    })),
  };
}

export function toOpenAiEmbeddingResponse(
  vectors: number[][],
  model: string,
  usage: { promptTokens: number },
) {
  return {
    object: "list",
    data: vectors.map((embedding, index) => ({ object: "embedding", index, embedding })),
    model,
    usage: { prompt_tokens: usage.promptTokens, total_tokens: usage.promptTokens },
  };
}
