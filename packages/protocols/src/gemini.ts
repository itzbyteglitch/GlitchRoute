import {
  asObject,
  GatewayError,
  type CanonicalMessage,
  type CanonicalRequest,
  type CanonicalResponse,
} from "@glitchroute/shared";
import { inferRequirements } from "./normalizer";

export function parseGeminiGenerateContent(body: unknown, modelFromPath: string): CanonicalRequest {
  const obj = asObject(body);
  const messages: CanonicalMessage[] = [];
  const systemInstruction = obj.systemInstruction ?? obj.system_instruction;
  if (systemInstruction && typeof systemInstruction === "object") {
    const parts = (systemInstruction as { parts?: Array<{ text?: string }> }).parts ?? [];
    const text = parts.map((p) => String(p.text ?? "")).join("");
    if (text) messages.push({ role: "system", content: text });
  }
  if (!Array.isArray(obj.contents) || obj.contents.length === 0) {
    throw GatewayError.badRequest('"contents" must be a non-empty array');
  }
  for (const [index, raw] of obj.contents.entries()) {
    const content = asObject(raw, `contents[${index}]`);
    const role = content.role === "model" ? "assistant" : "user";
    const parts = Array.isArray(content.parts) ? content.parts : [];
    messages.push({
      role,
      content: parts.map((part) => {
        const p = asObject(part, "part");
        const inline = p.inlineData ?? p.inline_data;
        if (inline && typeof inline === "object") {
          const data = asObject(inline, "inlineData");
          return {
            type: "image" as const,
            data: String(data.data ?? ""),
            mimeType: String(data.mimeType ?? data.mime_type ?? "image/png"),
          };
        }
        return { type: "text" as const, text: String(p.text ?? "") };
      }),
    });
  }
  const generationConfig = (obj.generationConfig ?? obj.generation_config ?? {}) as Record<string, unknown>;
  const request: CanonicalRequest = {
    model: modelFromPath,
    messages,
    stream: false,
    temperature:
      typeof generationConfig.temperature === "number" ? generationConfig.temperature : undefined,
    topP: typeof generationConfig.topP === "number" ? generationConfig.topP : undefined,
    maxTokens:
      typeof generationConfig.maxOutputTokens === "number"
        ? generationConfig.maxOutputTokens
        : undefined,
    stop: Array.isArray(generationConfig.stopSequences)
      ? generationConfig.stopSequences.map(String)
      : undefined,
    passthrough: {},
    requirements: {},
  };
  request.requirements = inferRequirements(request);
  return request;
}


export function toGeminiResponse(response: CanonicalResponse) {
  return {
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            ...(response.content ? [{ text: response.content }] : []),
            ...response.toolCalls.map((call) => {
              let args: unknown = {};
              try {
                args = JSON.parse(call.arguments || "{}");
              } catch {
                args = {};
              }
              return { functionCall: { name: call.name, args } };
            }),
          ],
        },
        finishReason: mapFinishReason(response.finishReason),
        index: 0,
      },
    ],
    usageMetadata: {
      promptTokenCount: response.usage.promptTokens,
      candidatesTokenCount: response.usage.completionTokens,
      totalTokenCount: response.usage.totalTokens,
    },
    modelVersion: response.model,
  };
}

export function mapFinishReason(reason: string): string {
  switch (reason) {
    case "length":
      return "MAX_TOKENS";
    case "tool_calls":
      return "STOP";
    case "content_filter":
      return "SAFETY";
    default:
      return "STOP";
  }
}
