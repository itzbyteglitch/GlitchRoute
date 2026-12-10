import {
  asObject,
  GatewayError,
  type CanonicalMessage,
  type CanonicalRequest,
  type CanonicalResponse,
} from "@glitchroute/shared";
import { inferRequirements } from "./normalizer";

export function parseAnthropicMessages(body: unknown): CanonicalRequest {
  const obj = asObject(body);
  if (!Array.isArray(obj.messages) || obj.messages.length === 0) {
    throw GatewayError.badRequest('"messages" must be a non-empty array');
  }
  const messages: CanonicalMessage[] = [];
  if (typeof obj.system === "string" && obj.system.trim()) {
    messages.push({ role: "system", content: obj.system });
  } else if (Array.isArray(obj.system)) {
    messages.push({
      role: "system",
      content: obj.system.map((part) => String((part as { text?: string }).text ?? "")).join(""),
    });
  }
  for (const [index, raw] of obj.messages.entries()) {
    const msg = asObject(raw, `messages[${index}]`);
    const role = msg.role === "assistant" ? "assistant" : "user";
    const content = Array.isArray(msg.content)
      ? msg.content.map((part) => {
          const p = asObject(part, "content part");
          if (p.type === "image") {
            const source = asObject(p.source, "image source");
            return {
              type: "image" as const,
              data: String(source.data ?? ""),
              mimeType: String(source.media_type ?? "image/png"),
            };
          }
          if (p.type === "tool_result") {
            return { type: "text" as const, text: JSON.stringify(p.content ?? "") };
          }
          return { type: "text" as const, text: String(p.text ?? "") };
        })
      : String(msg.content ?? "");
    messages.push({ role, content });
  }
  const tools = Array.isArray(obj.tools)
    ? obj.tools.map((t) => {
        const tool = asObject(t, "tool");
        return {
          name: String(tool.name ?? ""),
          description: typeof tool.description === "string" ? tool.description : undefined,
          parameters: tool.input_schema ?? { type: "object", properties: {} },
        };
      })
    : undefined;

  const request: CanonicalRequest = {
    model: typeof obj.model === "string" ? obj.model : "auto",
    messages,
    stream: obj.stream === true,
    temperature: typeof obj.temperature === "number" ? obj.temperature : undefined,
    topP: typeof obj.top_p === "number" ? obj.top_p : undefined,
    maxTokens: typeof obj.max_tokens === "number" ? obj.max_tokens : undefined,
    stop: Array.isArray(obj.stop_sequences) ? obj.stop_sequences.map(String) : undefined,
    tools,
    toolChoice: obj.tool_choice,
    responseFormat: undefined,
    passthrough: {},
    requirements: {},
  };
  request.requirements = inferRequirements(request);
  return request;
}


export function toAnthropicResponse(response: CanonicalResponse, requestedModel: string) {
  const content: Array<Record<string, unknown>> = [];
  if (response.content) content.push({ type: "text", text: response.content });
  for (const call of response.toolCalls) {
    let input: unknown = {};
    try {
      input = JSON.parse(call.arguments || "{}");
    } catch {
      input = { raw: call.arguments };
    }
    content.push({ type: "tool_use", id: call.id, name: call.name, input });
  }
  return {
    id: response.id,
    type: "message",
    role: "assistant",
    model: requestedModel,
    content: content.length > 0 ? content : [{ type: "text", text: "" }],
    stop_reason: mapStopReason(response.finishReason),
    stop_sequence: null,
    usage: {
      input_tokens: response.usage.promptTokens,
      output_tokens: response.usage.completionTokens,
    },
  };
}

export function mapStopReason(reason: string): string {
  switch (reason) {
    case "length":
      return "max_tokens";
    case "tool_calls":
      return "tool_use";
    case "content_filter":
      return "refusal";
    case "stop":
      return "end_turn";
    default:
      return "end_turn";
  }
}
