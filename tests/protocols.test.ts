import { describe, expect, it } from "vitest";
import {
  ClientStreamEncoder,
  parseAnthropicMessages,
  parseGeminiGenerateContent,
  parseOpenAiChat,
  parseUpstreamEvent,
  toAnthropicResponse,
  toGeminiResponse,
  toOpenAiResponse,
} from "@glitchroute/protocols";
import type { CanonicalResponse } from "@glitchroute/shared";

const canonicalResponse: CanonicalResponse = {
  id: "chatcmpl_test",
  model: "auto",
  created: 1_700_000_000,
  content: "hello",
  toolCalls: [],
  finishReason: "stop",
  usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
  raw: {},
};

describe("protocol normalisation", () => {
  it("parses OpenAI chat requests and preserves unknown fields", () => {
    const request = parseOpenAiChat({
      model: "auto",
      messages: [{ role: "user", content: "hi" }],
      temperature: 0.2,
      custom_flag: true,
    });
    expect(request.model).toBe("auto");
    expect(request.temperature).toBe(0.2);
    expect(request.passthrough.custom_flag).toBe(true);
  });

  it("rejects empty message arrays", () => {
    expect(() => parseOpenAiChat({ model: "auto", messages: [] })).toThrow();
  });

  it("extracts Anthropic system prompts", () => {
    const request = parseAnthropicMessages({
      model: "claude",
      system: "be terse",
      messages: [{ role: "user", content: "hi" }],
      max_tokens: 64,
    });
    expect(request.messages[0]).toMatchObject({ role: "system", content: "be terse" });
    expect(request.maxTokens).toBe(64);
  });

  it("maps Gemini contents into canonical messages", () => {
    const request = parseGeminiGenerateContent(
      {
        systemInstruction: { parts: [{ text: "sys" }] },
        contents: [{ role: "user", parts: [{ text: "hello" }] }],
        generationConfig: { temperature: 0.4, maxOutputTokens: 32 },
      },
      "gemini-2.5-flash",
    );
    expect(request.messages[0]?.role).toBe("system");
    expect(request.messages[1]?.role).toBe("user");
    expect(request.temperature).toBe(0.4);
    expect(request.maxTokens).toBe(32);
  });

  it("serialises canonical responses into every protocol", () => {
    const openai = toOpenAiResponse(canonicalResponse, "auto") as {
      choices: Array<{ message: { content: string } }>;
      usage: { total_tokens: number };
    };
    expect(openai.choices[0]?.message.content).toBe("hello");
    expect(openai.usage.total_tokens).toBe(7);

    const anthropic = toAnthropicResponse(canonicalResponse, "auto") as {
      content: Array<{ text?: string }>;
      stop_reason: string;
    };
    expect(anthropic.content[0]?.text).toBe("hello");
    expect(anthropic.stop_reason).toBe("end_turn");

    const gemini = toGeminiResponse(canonicalResponse) as {
      candidates: Array<{ content: { parts: Array<{ text?: string }> } }>;
    };
    expect(gemini.candidates[0]?.content.parts[0]?.text).toBe("hello");
  });

  it("parses upstream SSE payloads for all protocols", () => {
    expect(
      parseUpstreamEvent("openai", JSON.stringify({ choices: [{ delta: { content: "a" } }] })).delta?.text,
    ).toBe("a");
    expect(
      parseUpstreamEvent(
        "anthropic",
        JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "b" } }),
      ).delta?.text,
    ).toBe("b");
    expect(
      parseUpstreamEvent("gemini", JSON.stringify({ candidates: [{ content: { parts: [{ text: "c" }] } }] }))
        .delta?.text,
    ).toBe("c");
    expect(parseUpstreamEvent("openai", "[DONE]").done).toBe(true);
  });

  it("emits protocol-correct SSE frames and terminates OpenAI with [DONE]", () => {
    const decoder = new TextDecoder();
    const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };
    const openai = new ClientStreamEncoder("openai", "auto", "id1");
    const openaiFrames = [
      ...openai.start(),
      ...openai.push({ text: "hi" }),
      ...openai.end("stop", usage),
    ]
      .map((chunk) => decoder.decode(chunk))
      .join("");
    expect(openaiFrames).toContain('"object":"chat.completion.chunk"');
    expect(openaiFrames).toContain("data: [DONE]");

    const anthropic = new ClientStreamEncoder("anthropic", "auto", "id2");
    const anthropicFrames = [
      ...anthropic.start(),
      ...anthropic.push({ text: "hi" }),
      ...anthropic.end("stop", usage),
    ]
      .map((chunk) => decoder.decode(chunk))
      .join("");
    expect(anthropicFrames).toContain("event: message_start");
    expect(anthropicFrames).toContain("event: message_stop");
  });
});
