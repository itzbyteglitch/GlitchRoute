import {
  GatewayError,
  type CanonicalMessage,
  type CanonicalRequest,
  type CanonicalResponse,
  type CanonicalToolCall,
  type Candidate,
} from "@glitchroute/shared";
import type { ProviderDefinition } from "./registry";

export interface ProviderCredential {
  apiKey?: string;
  accessToken?: string;
  headers?: Record<string, string>;
}

export interface UpstreamRequest {
  url: string;
  init: RequestInit;
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, "")}${path}`;
}

function authHeaders(
  definition: ProviderDefinition,
  credential: ProviderCredential,
  protocol: Candidate["protocol"],
): Record<string, string> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    ...definition.defaultHeaders,
  };
  if (credential.headers) Object.assign(headers, credential.headers);
  const token = credential.apiKey ?? credential.accessToken;
  if (token) {
    if (protocol === "anthropic") headers["x-api-key"] = token;
    else if (protocol === "gemini") headers["x-goog-api-key"] = token;
    else headers.authorization = `Bearer ${token}`;
  }
  return headers;
}

function safeParse(value: string): unknown {
  try {
    return JSON.parse(value || "{}");
  } catch {
    return {};
  }
}

function openAiMessages(messages: CanonicalMessage[]) {
  return messages.map((m) => {
    const base: Record<string, unknown> = { role: m.role };
    base.content =
      typeof m.content === "string"
        ? m.content
        : m.content.map((part) =>
            part.type === "text"
              ? { type: "text", text: part.text }
              : {
                  type: "image_url",
                  image_url: { url: `data:${part.mimeType};base64,${part.data}` },
                },
          );
    if (m.name) base.name = m.name;
    if (m.toolCallId) base.tool_call_id = m.toolCallId;
    if (m.toolCalls?.length) {
      base.tool_calls = m.toolCalls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.name, arguments: tc.arguments },
      }));
    }
    return base;
  });
}

function anthropicMessages(messages: CanonicalMessage[]) {
  const system = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n\n");
  const rest = messages
    .filter((m) => m.role !== "system" && m.role !== "developer")
    .map((m) => {
      if (m.role === "tool") {
        return {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: m.toolCallId ?? "", content: m.content }],
        };
      }
      if (m.role === "assistant" && m.toolCalls?.length) {
        return {
          role: "assistant",
          content: [
            ...(typeof m.content === "string" && m.content ? [{ type: "text", text: m.content }] : []),
            ...m.toolCalls.map((tc) => ({
              type: "tool_use",
              id: tc.id,
              name: tc.name,
              input: safeParse(tc.arguments),
            })),
          ],
        };
      }
      return {
        role: m.role === "assistant" ? "assistant" : "user",
        content:
          typeof m.content === "string"
            ? m.content
            : m.content.map((part) =>
                part.type === "text"
                  ? { type: "text", text: part.text }
                  : {
                      type: "image",
                      source: { type: "base64", media_type: part.mimeType, data: part.data },
                    },
              ),
      };
    });
  return { system: system || undefined, messages: rest };
}

function geminiContents(messages: CanonicalMessage[]) {
  const system = messages
    .filter((m) => m.role === "system" || m.role === "developer")
    .map((m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content)))
    .join("\n\n");
  const contents = messages
    .filter((m) => m.role !== "system" && m.role !== "developer")
    .map((m) => ({
      role: m.role === "assistant" ? "model" : "user",
      parts:
        typeof m.content === "string"
          ? [{ text: m.content }]
          : m.content.map((part) =>
              part.type === "text"
                ? { text: part.text }
                : { inlineData: { mimeType: part.mimeType, data: part.data } },
            ),
    }));
  return { systemInstruction: system ? { parts: [{ text: system }] } : undefined, contents };
}

export function buildUpstreamRequest(
  definition: ProviderDefinition,
  candidate: Candidate,
  credential: ProviderCredential,
  request: CanonicalRequest,
): UpstreamRequest {
  const headers = authHeaders(definition, credential, candidate.protocol);

  if (candidate.protocol === "openai") {
    const body: Record<string, unknown> = {
      model: candidate.upstreamModel,
      messages: openAiMessages(request.messages),
      stream: request.stream,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.topP !== undefined ? { top_p: request.topP } : {}),
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      ...(request.stop ? { stop: request.stop } : {}),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((t) => ({
              type: "function",
              function: { name: t.name, description: t.description, parameters: t.parameters },
            })),
          }
        : {}),
      ...(request.toolChoice !== undefined ? { tool_choice: request.toolChoice } : {}),
      ...(request.responseFormat !== undefined ? { response_format: request.responseFormat } : {}),
      ...(request.seed !== undefined ? { seed: request.seed } : {}),
      ...(request.user ? { user: request.user } : {}),
      ...(request.stream ? { stream_options: { include_usage: true } } : {}),
      ...request.passthrough,
    };
    return {
      url: joinUrl(candidate.baseUrl, "/chat/completions"),
      init: { method: "POST", headers, body: JSON.stringify(body) },
    };
  }

  if (candidate.protocol === "anthropic") {
    const { system, messages } = anthropicMessages(request.messages);
    const body: Record<string, unknown> = {
      model: candidate.upstreamModel,
      messages,
      max_tokens: request.maxTokens ?? 4096,
      stream: request.stream,
      ...(system ? { system } : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.topP !== undefined ? { top_p: request.topP } : {}),
      ...(request.stop ? { stop_sequences: request.stop } : {}),
      ...(request.tools?.length
        ? {
            tools: request.tools.map((t) => ({
              name: t.name,
              description: t.description,
              input_schema: t.parameters,
            })),
          }
        : {}),
    };
    return {
      url: joinUrl(candidate.baseUrl, "/messages"),
      init: { method: "POST", headers, body: JSON.stringify(body) },
    };
  }

  const { systemInstruction, contents } = geminiContents(request.messages);
  const generationConfig: Record<string, unknown> = {};
  if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
  if (request.topP !== undefined) generationConfig.topP = request.topP;
  if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
  if (request.stop) generationConfig.stopSequences = request.stop;
  if (request.responseFormat) generationConfig.responseMimeType = "application/json";
  const body: Record<string, unknown> = {
    contents,
    ...(systemInstruction ? { systemInstruction } : {}),
    ...(Object.keys(generationConfig).length ? { generationConfig } : {}),
    ...(request.tools?.length
      ? {
          tools: [
            {
              functionDeclarations: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
            },
          ],
        }
      : {}),
  };
  const method = request.stream ? "streamGenerateContent" : "generateContent";
  const query = request.stream ? "?alt=sse" : "";
  return {
    url: joinUrl(
      candidate.baseUrl,
      `/models/${encodeURIComponent(candidate.upstreamModel)}:${method}${query}`,
    ),
    init: { method: "POST", headers, body: JSON.stringify(body) },
  };
}

export function parseUpstreamResponse(
  candidate: Candidate,
  json: unknown,
  requestedModel: string,
): CanonicalResponse {
  const obj = (json ?? {}) as Record<string, unknown>;
  const id = String(obj.id ?? `chatcmpl_${crypto.randomUUID().replace(/-/g, "")}`);
  const created = typeof obj.created === "number" ? obj.created : Math.floor(Date.now() / 1000);

  if (candidate.protocol === "openai") {
    const choices = (obj.choices as Array<Record<string, unknown>> | undefined) ?? [];
    const choice = choices[0] ?? {};
    const message = (choice.message ?? {}) as Record<string, unknown>;
    const toolCalls: CanonicalToolCall[] = Array.isArray(message.tool_calls)
      ? (message.tool_calls as Array<Record<string, unknown>>).map((tc) => {
          const fn = (tc.function ?? {}) as Record<string, unknown>;
          return {
            id: String(tc.id ?? ""),
            name: String(fn.name ?? ""),
            arguments:
              typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          };
        })
      : [];
    const usage = (obj.usage ?? {}) as Record<string, number>;
    return {
      id,
      model: requestedModel,
      created,
      content: typeof message.content === "string" ? message.content : "",
      toolCalls,
      finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : "stop",
      usage: {
        promptTokens: usage.prompt_tokens ?? 0,
        completionTokens: usage.completion_tokens ?? 0,
        totalTokens: usage.total_tokens ?? (usage.prompt_tokens ?? 0) + (usage.completion_tokens ?? 0),
      },
      raw: json,
    };
  }

  if (candidate.protocol === "anthropic") {
    const content = (obj.content as Array<Record<string, unknown>> | undefined) ?? [];
    const text = content
      .filter((block) => block.type === "text")
      .map((block) => String(block.text ?? ""))
      .join("");
    const toolCalls: CanonicalToolCall[] = content
      .filter((block) => block.type === "tool_use")
      .map((block) => ({
        id: String(block.id ?? ""),
        name: String(block.name ?? ""),
        arguments: JSON.stringify(block.input ?? {}),
      }));
    const usage = (obj.usage ?? {}) as Record<string, number>;
    const stop = String(obj.stop_reason ?? "end_turn");
    return {
      id,
      model: requestedModel,
      created,
      content: text,
      toolCalls,
      finishReason: stop === "max_tokens" ? "length" : stop === "tool_use" ? "tool_calls" : "stop",
      usage: {
        promptTokens: usage.input_tokens ?? 0,
        completionTokens: usage.output_tokens ?? 0,
        totalTokens: (usage.input_tokens ?? 0) + (usage.output_tokens ?? 0),
      },
      raw: json,
    };
  }

  const candidates = (obj.candidates as Array<Record<string, unknown>> | undefined) ?? [];
  const first = candidates[0] ?? {};
  const content = (first.content ?? {}) as Record<string, unknown>;
  const parts = (content.parts as Array<Record<string, unknown>> | undefined) ?? [];
  const toolCalls: CanonicalToolCall[] = [];
  let text = "";
  for (const part of parts) {
    if (typeof part.text === "string") text += part.text;
    const fc = part.functionCall as Record<string, unknown> | undefined;
    if (fc) {
      toolCalls.push({
        id: `call_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`,
        name: String(fc.name ?? ""),
        arguments: JSON.stringify(fc.args ?? {}),
      });
    }
  }
  const usageMetadata = (obj.usageMetadata ?? {}) as Record<string, number>;
  const finish = String(first.finishReason ?? "STOP");
  return {
    id,
    model: requestedModel,
    created,
    content: text,
    toolCalls,
    finishReason: finish === "MAX_TOKENS" ? "length" : toolCalls.length > 0 ? "tool_calls" : "stop",
    usage: {
      promptTokens: usageMetadata.promptTokenCount ?? 0,
      completionTokens: usageMetadata.candidatesTokenCount ?? 0,
      totalTokens: usageMetadata.totalTokenCount ?? 0,
    },
    raw: json,
  };
}

export function buildDiscoveryRequest(
  definition: ProviderDefinition,
  baseUrl: string,
  credential: ProviderCredential,
): UpstreamRequest {
  const headers = authHeaders(definition, credential, definition.protocol);
  const url =
    definition.protocol === "gemini"
      ? joinUrl(baseUrl, `${definition.modelsPath}?pageSize=1000`)
      : joinUrl(baseUrl, definition.modelsPath);
  return { url, init: { method: "GET", headers } };
}

export interface DiscoveredModel {
  id: string;
  displayName?: string;
  contextTokens?: number;
  inputCostPerMTok?: number;
  outputCostPerMTok?: number;
}

function perMillion(value: unknown): number | undefined {
  const price = Number(value);
  return Number.isFinite(price) && price >= 0 ? Math.round(price * 1e6 * 1e4) / 1e4 : undefined;
}

/**
 * Reads the metadata providers actually publish (OpenRouter reports context_length and
 * per-token pricing, Gemini reports inputTokenLimit) so the catalog is not a wall of 8k rows.
 */
export function parseDiscoveryModels(definition: ProviderDefinition, json: unknown): DiscoveredModel[] {
  const obj = (json ?? {}) as Record<string, unknown>;
  if (definition.protocol === "gemini") {
    const models = (obj.models as Array<Record<string, unknown>> | undefined) ?? [];
    return models
      .map((m) => ({
        id: String(m.name ?? "").replace(/^models\//, ""),
        displayName: typeof m.displayName === "string" ? m.displayName : undefined,
        contextTokens: Number(m.inputTokenLimit) > 0 ? Number(m.inputTokenLimit) : undefined,
      }))
      .filter((m) => m.id);
  }
  const data = (obj.data as Array<Record<string, unknown>> | undefined) ?? [];
  return data
    .map((m) => {
      const pricing = (m.pricing ?? {}) as Record<string, unknown>;
      const context = Number(m.context_length ?? m.context_window ?? 0);
      return {
        id: String(m.id ?? ""),
        displayName: typeof m.name === "string" ? m.name : undefined,
        contextTokens: context > 0 ? context : undefined,
        inputCostPerMTok: perMillion(pricing.prompt),
        outputCostPerMTok: perMillion(pricing.completion),
      };
    })
    .filter((m) => m.id);
}

export function parseDiscoveryResponse(definition: ProviderDefinition, json: unknown): string[] {
  return parseDiscoveryModels(definition, json).map((model) => model.id);
}

/** Upstreams wrap the useful sentence in their own JSON; surface that instead of the envelope. */
function readableUpstreamMessage(body: string, status: number): string {
  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    const inner = parsed.error;
    const text =
      typeof inner === "string"
        ? inner
        : inner && typeof inner === "object" && "message" in inner
          ? String((inner as { message: unknown }).message)
          : typeof parsed.message === "string"
            ? parsed.message
            : null;
    if (text) return text.slice(0, 400);
  } catch {
    // not JSON: fall through to the raw body
  }
  return body.slice(0, 400) || `Provider returned ${status}`;
}

export function upstreamError(message: string, status: number) {
  const retryable = [402, 408, 409, 425, 429, 500, 502, 503, 504, 529].includes(status);
  const category =
    status === 402
      ? "quota_exceeded"
      : status === 429
      ? "rate_limit"
      : status === 401 || status === 403
        ? "permission"
        : status === 404
          ? "not_found"
          : status === 408 || status === 504
            ? "timeout"
            : status >= 500
              ? "provider_error"
              : "invalid_request";
  return new GatewayError(category, readableUpstreamMessage(message, status), {
    retryable,
    providerStatus: status,
  });
}
