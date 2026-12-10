import { describe, expect, it } from "vitest";
import { streamingResponse } from "../apps/gateway/src/execution/streaming";
import { candidate } from "./fixtures";
import type { Env } from "../apps/gateway/src/env";

/** Minimal D1 stand-in: every statement resolves so the usage/log writes settle. */
function stubDb() {
  const statement = {
    bind: () => statement,
    run: async () => ({ meta: { changes: 1 }, results: [], success: true }),
    first: async () => null,
    all: async () => ({ results: [], success: true }),
  };
  return { prepare: () => statement } as unknown as Env["DB"];
}

function sse(events: unknown[], done = true): string {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return done ? `${body}data: [DONE]\n\n` : body;
}

function upstreamStream(body: string, chunkSize = 37): Response {
  const bytes = new TextEncoder().encode(body);
  let offset = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        controller.enqueue(bytes.slice(offset, offset + chunkSize));
        offset += chunkSize;
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

function openaiChunk(text: string | null, finish: string | null = null) {
  return {
    id: "gen-1",
    object: "chat.completion.chunk",
    choices: [{ index: 0, delta: text ? { content: text } : {}, finish_reason: finish }],
  };
}

async function collect(response: Response): Promise<string[]> {
  const text = await response.text();
  return text
    .split("\n\n")
    .map((block) =>
      block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trim())
        .join(""),
    )
    .filter(Boolean);
}

function build(upstreamBody: string, protocol: "openai" | "anthropic" = "openai") {
  return streamingResponse({
    env: { DB: stubDb() } as unknown as Env,
    ctx: { requestId: "req_test" } as never,
    upstream: upstreamStream(upstreamBody),
    candidate: candidate({ protocol }),
    protocol,
    upstreamProtocol: "openai",
    requestedModel: "glitch/auto",
    identity: { key: { id: "key_1" } } as never,
    started: Date.now(),
    attempts: 1,
    cost: () => 0,
  });
}

describe("streaming translation", () => {
  it("relays every text delta and closes with a single terminal chunk", async () => {
    const events = [
      openaiChunk(null),
      openaiChunk("Hel"),
      openaiChunk("lo "),
      openaiChunk("world"),
      { ...openaiChunk(null, "stop"), usage: { prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 } },
    ];
    const frames = await collect(build(sse(events)));
    const payloads = frames.filter((frame) => frame !== "[DONE]").map((frame) => JSON.parse(frame));

    const text = payloads
      .map((payload) => payload.choices[0]?.delta?.content ?? "")
      .join("");
    expect(text).toBe("Hello world");

    const terminal = payloads.filter((payload) => payload.choices[0]?.finish_reason);
    expect(terminal).toHaveLength(1);
    expect(terminal[0].choices[0].finish_reason).toBe("stop");
    expect(terminal[0].usage).toEqual({ prompt_tokens: 9, completion_tokens: 3, total_tokens: 12 });
    expect(frames.at(-1)).toBe("[DONE]");
  });

  it("translates the same stream into anthropic events", async () => {
    const events = [openaiChunk("Hi"), { ...openaiChunk(null, "length"), usage: { prompt_tokens: 4, completion_tokens: 1, total_tokens: 5 } }];
    const frames = await collect(build(sse(events), "anthropic"));
    const types = frames.map((frame) => JSON.parse(frame).type);

    expect(types[0]).toBe("message_start");
    expect(types).toContain("content_block_delta");
    expect(types).toContain("message_delta");
    expect(types.at(-1)).toBe("message_stop");
    const delta = frames.map((frame) => JSON.parse(frame)).find((event) => event.type === "message_delta");
    expect(delta.delta.stop_reason).toBe("max_tokens");
  });

  it("survives a payload split across chunk boundaries", async () => {
    const events = [openaiChunk("split "), openaiChunk("payload")];
    const response = streamingResponse({
      env: { DB: stubDb() } as unknown as Env,
      ctx: { requestId: "req_test" } as never,
      upstream: upstreamStream(sse(events), 5),
      candidate: candidate({ protocol: "openai" }),
      protocol: "openai",
      upstreamProtocol: "openai",
      requestedModel: "glitch/auto",
      identity: { key: { id: "key_1" } } as never,
      started: Date.now(),
      attempts: 1,
      cost: () => 0,
    });
    const frames = await collect(response);
    const text = frames
      .filter((frame) => frame !== "[DONE]")
      .map((frame) => JSON.parse(frame).choices[0]?.delta?.content ?? "")
      .join("");
    expect(text).toBe("split payload");
  });
});
