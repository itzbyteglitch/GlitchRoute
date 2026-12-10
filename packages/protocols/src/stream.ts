import type { CanonicalUsage, Protocol } from "@glitchroute/shared";

export interface CanonicalDelta {
  text?: string;
  toolCall?: { index: number; id?: string; name?: string; arguments?: string };
  finishReason?: string;
  usage?: Partial<CanonicalUsage>;
  error?: string;
}

export interface ParsedUpstreamEvent {
  done: boolean;
  delta?: CanonicalDelta;
}

function safeJson(data: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(data);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Decodes one upstream SSE `data:` payload into the canonical delta shape. */
export function parseUpstreamEvent(protocol: Protocol, data: string): ParsedUpstreamEvent {
  if (data === "[DONE]") return { done: true };
  const json = safeJson(data);
  if (!json) return { done: false };

  if (json.error) {
    const error = json.error as { message?: string } | string;
    return {
      done: false,
      delta: { error: typeof error === "string" ? error : (error.message ?? "upstream error") },
    };
  }

  if (protocol === "openai") {
    const choices = (json.choices as Array<Record<string, unknown>> | undefined) ?? [];
    const choice = choices[0];
    if (!choice) return { done: false };
    const delta = (choice.delta ?? {}) as Record<string, unknown>;
    const usage = json.usage as Record<string, number> | undefined;
    const toolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
    const firstCall = toolCalls?.[0];
    const fn = firstCall?.function as Record<string, unknown> | undefined;
    return {
      done: false,
      delta: {
        text: typeof delta.content === "string" ? delta.content : undefined,
        toolCall: firstCall
          ? {
              index: Number(firstCall.index ?? 0),
              id: typeof firstCall.id === "string" ? firstCall.id : undefined,
              name: typeof fn?.name === "string" ? fn.name : undefined,
              arguments: typeof fn?.arguments === "string" ? fn.arguments : undefined,
            }
          : undefined,
        finishReason: typeof choice.finish_reason === "string" ? choice.finish_reason : undefined,
        usage: usage
          ? {
              promptTokens: usage.prompt_tokens,
              completionTokens: usage.completion_tokens,
              totalTokens: usage.total_tokens,
            }
          : undefined,
      },
    };
  }

  if (protocol === "anthropic") {
    const type = String(json.type ?? "");
    if (type === "message_stop") return { done: true };
    if (type === "content_block_delta") {
      const delta = (json.delta ?? {}) as Record<string, unknown>;
      return {
        done: false,
        delta: {
          text: typeof delta.text === "string" ? delta.text : undefined,
          toolCall:
            delta.type === "input_json_delta"
              ? { index: Number(json.index ?? 0), arguments: String(delta.partial_json ?? "") }
              : undefined,
        },
      };
    }
    if (type === "content_block_start") {
      const block = (json.content_block ?? {}) as Record<string, unknown>;
      return {
        done: false,
        delta:
          block.type === "tool_use"
            ? {
                toolCall: {
                  index: Number(json.index ?? 0),
                  id: String(block.id ?? ""),
                  name: String(block.name ?? ""),
                },
              }
            : undefined,
      };
    }
    if (type === "message_delta") {
      const delta = (json.delta ?? {}) as Record<string, unknown>;
      const usage = (json.usage ?? {}) as Record<string, number>;
      return {
        done: false,
        delta: {
          finishReason: typeof delta.stop_reason === "string" ? delta.stop_reason : undefined,
          usage: usage.output_tokens
            ? { completionTokens: usage.output_tokens, promptTokens: usage.input_tokens ?? 0 }
            : undefined,
        },
      };
    }
    if (type === "message_start") {
      const message = (json.message ?? {}) as Record<string, unknown>;
      const usage = (message.usage ?? {}) as Record<string, number>;
      return {
        done: false,
        delta: { usage: { promptTokens: usage.input_tokens ?? 0 } },
      };
    }
    return { done: false };
  }

  // gemini
  const candidates = (json.candidates as Array<Record<string, unknown>> | undefined) ?? [];
  const candidate = candidates[0];
  const usageMetadata = json.usageMetadata as Record<string, number> | undefined;
  if (!candidate) {
    return {
      done: false,
      delta: usageMetadata
        ? {
            usage: {
              promptTokens: usageMetadata.promptTokenCount ?? 0,
              completionTokens: usageMetadata.candidatesTokenCount ?? 0,
              totalTokens: usageMetadata.totalTokenCount ?? 0,
            },
          }
        : undefined,
    };
  }
  const content = (candidate.content ?? {}) as Record<string, unknown>;
  const parts = (content.parts as Array<Record<string, unknown>> | undefined) ?? [];
  const text = parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("");
  return {
    done: false,
    delta: {
      text: text || undefined,
      finishReason: typeof candidate.finishReason === "string" ? candidate.finishReason : undefined,
      usage: usageMetadata
        ? {
            promptTokens: usageMetadata.promptTokenCount ?? 0,
            completionTokens: usageMetadata.candidatesTokenCount ?? 0,
            totalTokens: usageMetadata.totalTokenCount ?? 0,
          }
        : undefined,
    },
  };
}

const enc = new TextEncoder();

function sse(event: string | null, payload: unknown): string {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload);
  return `${event ? `event: ${event}\n` : ""}data: ${data}\n\n`;
}

/** Serializes canonical deltas into the client's protocol wire format. */
export class ClientStreamEncoder {
  private toolIndex = -1;
  private started = false;
  private readonly created = Math.floor(Date.now() / 1000);

  constructor(
    private readonly protocol: Protocol,
    private readonly model: string,
    private readonly id: string,
  ) {}

  start(): Uint8Array[] {
    if (this.started) return [];
    this.started = true;
    if (this.protocol === "anthropic") {
      return [
        enc.encode(
          sse("message_start", {
            type: "message_start",
            message: {
              id: this.id,
              type: "message",
              role: "assistant",
              model: this.model,
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 0, output_tokens: 0 },
            },
          }),
        ),
      ];
    }
    if (this.protocol === "openai") {
      return [
        enc.encode(
          sse(null, {
            id: this.id,
            object: "chat.completion.chunk",
            created: this.created,
            model: this.model,
            choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
          }),
        ),
      ];
    }
    return [];
  }

  push(delta: CanonicalDelta): Uint8Array[] {
    if (this.protocol === "openai") {
      const choice: Record<string, unknown> = { index: 0, delta: {}, finish_reason: null };
      const body: Record<string, unknown> = {
        id: this.id,
        object: "chat.completion.chunk",
        created: this.created,
        model: this.model,
        choices: [choice],
      };
      if (delta.text) (choice.delta as Record<string, unknown>).content = delta.text;
      if (delta.toolCall) {
        this.toolIndex = delta.toolCall.index;
        (choice.delta as Record<string, unknown>).tool_calls = [
          {
            index: delta.toolCall.index,
            ...(delta.toolCall.id ? { id: delta.toolCall.id, type: "function" } : {}),
            function: {
              ...(delta.toolCall.name ? { name: delta.toolCall.name } : {}),
              ...(delta.toolCall.arguments ? { arguments: delta.toolCall.arguments } : {}),
            },
          },
        ];
      }
      if (delta.finishReason) choice.finish_reason = delta.finishReason;
      if (delta.usage) {
        body.usage = {
          prompt_tokens: delta.usage.promptTokens ?? 0,
          completion_tokens: delta.usage.completionTokens ?? 0,
          total_tokens: delta.usage.totalTokens ?? 0,
        };
      }
      if (delta.error) return [enc.encode(sse(null, { error: { message: delta.error } }))];
      return [enc.encode(sse(null, body))];
    }

    if (this.protocol === "anthropic") {
      const out: Uint8Array[] = [];
      if (delta.text) {
        out.push(
          enc.encode(
            sse("content_block_delta", {
              type: "content_block_delta",
              index: 0,
              delta: { type: "text_delta", text: delta.text },
            }),
          ),
        );
      }
      if (delta.toolCall) {
        this.toolIndex = delta.toolCall.index;
        out.push(
          enc.encode(
            sse("content_block_delta", {
              type: "content_block_delta",
              index: delta.toolCall.index,
              delta: {
                type: "input_json_delta",
                partial_json: delta.toolCall.arguments ?? "",
              },
            }),
          ),
        );
      }
      if (delta.error) {
        out.push(
          enc.encode(
            sse("error", { type: "error", error: { type: "api_error", message: delta.error } }),
          ),
        );
      }
      return out;
    }

    // gemini
    if (delta.error) return [enc.encode(sse(null, { error: { message: delta.error } }))];
    const parts: Array<Record<string, unknown>> = [];
    if (delta.text) parts.push({ text: delta.text });
    if (delta.toolCall) {
      let args: unknown = {};
      try {
        args = JSON.parse(delta.toolCall.arguments || "{}");
      } catch {
        args = {};
      }
      parts.push({ functionCall: { name: delta.toolCall.name ?? "", args } });
    }
    return [
      enc.encode(
        sse(null, {
          candidates: [
            {
              content: { role: "model", parts },
              index: 0,
              ...(delta.finishReason ? { finishReason: delta.finishReason } : {}),
            },
          ],
          ...(delta.usage
            ? {
                usageMetadata: {
                  promptTokenCount: delta.usage.promptTokens ?? 0,
                  candidatesTokenCount: delta.usage.completionTokens ?? 0,
                  totalTokenCount: delta.usage.totalTokens ?? 0,
                },
              }
            : {}),
        }),
      ),
    ];
  }

  end(finishReason: string, usage: CanonicalUsage): Uint8Array[] {
    if (this.protocol === "openai") {
      return [
        enc.encode(
          sse(null, {
            id: this.id,
            object: "chat.completion.chunk",
            created: this.created,
            model: this.model,
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
            usage: {
              prompt_tokens: usage.promptTokens,
              completion_tokens: usage.completionTokens,
              total_tokens: usage.totalTokens,
            },
          }),
        ),
        enc.encode("data: [DONE]\n\n"),
      ];
    }
    if (this.protocol === "anthropic") {
      return [
        enc.encode(sse("content_block_stop", { type: "content_block_stop", index: 0 })),
        enc.encode(
          sse("message_delta", {
            type: "message_delta",
            delta: { stop_reason: mapAnthropicStop(finishReason), stop_sequence: null },
            usage: { output_tokens: usage.completionTokens },
          }),
        ),
        enc.encode(sse("message_stop", { type: "message_stop" })),
      ];
    }
    return [
      enc.encode(
        sse(null, {
          candidates: [{ content: { role: "model", parts: [] }, finishReason: mapGeminiStop(finishReason), index: 0 }],
          usageMetadata: {
            promptTokenCount: usage.promptTokens,
            candidatesTokenCount: usage.completionTokens,
            totalTokenCount: usage.totalTokens,
          },
        }),
      ),
    ];
  }

  error(message: string): Uint8Array[] {
    if (this.protocol === "anthropic") {
      return [
        enc.encode(
          sse("error", { type: "error", error: { type: "api_error", message } }),
        ),
      ];
    }
    return [enc.encode(sse(null, { error: { message } }))];
  }
}

function mapAnthropicStop(reason: string): string {
  switch (reason) {
    case "length":
      return "max_tokens";
    case "tool_calls":
      return "tool_use";
    default:
      return "end_turn";
  }
}

function mapGeminiStop(reason: string): string {
  return reason === "length" ? "MAX_TOKENS" : "STOP";
}
