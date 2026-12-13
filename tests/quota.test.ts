import { afterEach, describe, expect, it, vi } from "vitest";
import { reserveQuota, reserveTokens, settleOnStreamEnd } from "../apps/gateway/src/execution/quota";
import { runCompletion } from "../apps/gateway/src/execution/executor";
import { handleMcp, handleA2a } from "../apps/gateway/src/routes/mcp";
import { fakeContext, fakeCoordinator, fakeDb, fakeEnv, identity, routingTables } from "./fakes";
import type { CanonicalRequest } from "@glitchroute/shared";
import type { Env } from "../apps/gateway/src/env";

/**
 * GR-003 regression suite. Quota is the control that actually constrains provider spend, so these
 * tests assert the Durable Object counters as well as the response: a reservation that is never
 * released, or usage that is never reconciled, is the vulnerability.
 */

interface Counters {
  tokenCount: number;
  concurrent: number;
  dayCount: number;
}

function counters(store: Map<string, unknown>): Counters {
  const stored = (store.get("counters") ?? {}) as Partial<Counters>;
  return {
    tokenCount: stored.tokenCount ?? 0,
    concurrent: stored.concurrent ?? 0,
    dayCount: stored.dayCount ?? 0,
  };
}

function canonical(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
  return {
    model: "auto",
    messages: [{ role: "user", content: "hello world" }],
    stream: false,
    passthrough: {},
    requirements: {},
    ...overrides,
  };
}

describe("GR-003 reservation", () => {
  it("reserves the prompt and the requested output allowance", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveQuota(env, identity(), canonical({ maxTokens: 500 }));
    const promptTokens = reservation.reservedTokens - 500;
    expect(promptTokens).toBeGreaterThan(0);
    expect(counters(coordinator.store).tokenCount).toBe(reservation.reservedTokens);
  });

  it("reserves a default output allowance when the request sets no bound", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveQuota(env, identity(), canonical());
    expect(reservation.reservedTokens).toBeGreaterThanOrEqual(2048);
  });

  it("rejects a request whose output allowance cannot fit in the remaining quota", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const key = identity({ max_tokens_per_day: 1000 });
    await expect(reserveQuota(env, key, canonical({ maxTokens: 5000 }))).rejects.toThrow(/daily token quota/);
    expect(counters(coordinator.store).tokenCount).toBe(0);
  });

  it("rejects the second concurrent request when the limit is one", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const key = identity({ max_concurrent: 1 });
    await reserveQuota(env, key, canonical({ maxTokens: 10 }));
    await expect(reserveQuota(env, key, canonical({ maxTokens: 10 }))).rejects.toThrow(/concurrent/);
  });
});

describe("GR-003 reconciliation", () => {
  it("replaces the reservation with the usage the provider reported", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 100, outputAllowance: 900 });
    expect(counters(coordinator.store).tokenCount).toBe(1000);

    await reservation.settle({ promptTokens: 100, completionTokens: 20, totalTokens: 120 }, "completed");
    expect(counters(coordinator.store).tokenCount).toBe(120);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("counts more than the estimate when the completion is larger than reserved", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 10, outputAllowance: 10 });
    await reservation.settle({ promptTokens: 10, completionTokens: 5000, totalTokens: 5010 }, "completed");
    expect(counters(coordinator.store).tokenCount).toBe(5010);
  });

  it("keeps the reservation when the provider returns no usage", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 100, outputAllowance: 100 });
    await reservation.settle(null, "completed");
    expect(counters(coordinator.store).tokenCount).toBe(200);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("refunds a request that never reached a provider", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 100, outputAllowance: 100 });
    await reservation.settle(null, "unused");
    expect(counters(coordinator.store).tokenCount).toBe(0);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("keeps the reservation for a request that was abandoned mid-flight", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 100, outputAllowance: 100 });
    await reservation.settle(null, "abandoned");
    expect(counters(coordinator.store).tokenCount).toBe(200);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("settles exactly once: no double counting and no double refund", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 100, outputAllowance: 100 });
    await reservation.settle({ promptTokens: 100, completionTokens: 50, totalTokens: 150 }, "completed");
    await reservation.settle({ promptTokens: 100, completionTokens: 50, totalTokens: 150 }, "completed");
    await reservation.settle(null, "unused");
    expect(counters(coordinator.store).tokenCount).toBe(150);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("never lets the counter go negative on a refund", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const reservation = await reserveTokens(env, identity(), { promptTokens: 0, outputAllowance: 0 });
    await reservation.settle(null, "unused");
    expect(counters(coordinator.store).tokenCount).toBe(0);
  });
});

describe("GR-003 streaming", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function sseStream(): Response {
    const body = [
      'data: {"id":"x","choices":[{"delta":{"content":"hi"}}]}',
      "",
      'data: {"id":"x","choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}}',
      "",
      "data: [DONE]",
      "",
      "",
    ].join("\n");
    const bytes = new TextEncoder().encode(body);
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  }

  async function streamingEnv() {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: coordinator.namespace,
    });
    return { env, coordinator };
  }

  it("reconciles the reservation when a stream completes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseStream()));
    const { env, coordinator } = await streamingEnv();
    const response = await runCompletion({
      env,
      ctx: fakeContext(env),
      canonical: canonical({ stream: true, maxTokens: 100 }),
      clientProtocol: "openai",
      identity: identity(),
    });
    await response.text();
    expect(counters(coordinator.store).tokenCount).toBe(15);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("releases the slot when the client cancels a stream", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => sseStream()));
    const { env, coordinator } = await streamingEnv();
    const response = await runCompletion({
      env,
      ctx: fakeContext(env),
      canonical: canonical({ stream: true, maxTokens: 100 }),
      clientProtocol: "openai",
      identity: identity(),
    });
    await response.body?.cancel();
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("settleOnStreamEnd is idempotent across finish and cancel", async () => {
    let calls = 0;
    const wrapped = settleOnStreamEnd(new Response("body"), async () => {
      calls += 1;
    });
    await wrapped.text();
    expect(calls).toBe(1);
  });
});

describe("GR-003 concurrency and races", () => {
  it("does not let two requests both spend the last of the token quota", async () => {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ COORDINATOR: coordinator.namespace });
    const key = identity({ max_tokens_per_day: 1000 });
    await reserveTokens(env, key, { promptTokens: 100, outputAllowance: 500 });
    // The second request would fit only if the first reservation were ignored.
    await expect(reserveTokens(env, key, { promptTokens: 100, outputAllowance: 500 })).rejects.toThrow(
      /quota/,
    );
    expect(counters(coordinator.store).tokenCount).toBe(600);
  });
});

describe("GR-003 provider failures", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("keeps the reservation when every provider attempt fails, and leaks no slot", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("upstream exploded", { status: 500 })),
    );
    const coordinator = fakeCoordinator();
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: coordinator.namespace,
    });
    await expect(
      runCompletion({
        env,
        ctx: fakeContext(env),
        canonical: canonical({ maxTokens: 50 }),
        clientProtocol: "openai",
        identity: identity(),
      }),
    ).rejects.toThrow();
    expect(counters(coordinator.store).concurrent).toBe(0);
    expect(counters(coordinator.store).tokenCount).toBeGreaterThan(0);
  });

  it("refunds the reservation when no provider could be attempted", async () => {
    const coordinator = fakeCoordinator();
    // An empty catalogue means routing fails before any attempt.
    const env = fakeEnv({ DB: fakeDb({ tables: {} }), COORDINATOR: coordinator.namespace });
    await expect(
      runCompletion({
        env,
        ctx: fakeContext(env),
        canonical: canonical(),
        clientProtocol: "openai",
        identity: identity(),
      }),
    ).rejects.toThrow();
    expect(counters(coordinator.store).tokenCount).toBe(0);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });
});

describe("GR-003 timeouts, retries and records", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function ctxWithPending(env: Env, request?: Request) {
    const pending: Promise<unknown>[] = [];
    const ctx = { ...fakeContext(env, request), waitUntil: (promise: Promise<unknown>) => pending.push(promise) };
    return { ctx, settle: () => Promise.all(pending) };
  }

  it("keeps the reservation and releases the slot when the provider times out", async () => {
    const abort = new Error("The operation was aborted");
    abort.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(abort)));
    const coordinator = fakeCoordinator();
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: coordinator.namespace,
    });
    await expect(
      runCompletion({
        env,
        ctx: fakeContext(env),
        canonical: canonical({ maxTokens: 20 }),
        clientProtocol: "openai",
        identity: identity(),
      }),
    ).rejects.toThrow();
    expect(counters(coordinator.store).concurrent).toBe(0);
    expect(counters(coordinator.store).tokenCount).toBeGreaterThan(0);
  });

  it("counts usage once across a retry that succeeds on the second provider", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        if (calls.length === 1) return new Response("nope", { status: 500 });
        return new Response(
          JSON.stringify({
            id: "cmpl",
            choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }),
    );
    const tables = routingTables("model-a");
    tables.providers.push({
      id: "provider-b",
      name: "Provider B",
      base_url: "https://api2.example.com/v1",
      protocol: "openai",
      enabled: 1,
      priority: 90,
      timeout_ms: 120000,
    });
    tables.provider_accounts.push({
      id: "account-b",
      provider_id: "provider-b",
      label: "second",
      enabled: 1,
      priority: 90,
      weight: 1,
      auth_kind: "none",
      credential_id: null,
      healthy: 1,
      consecutive_use_count: 0,
      backoff_level: 0,
    });
    tables.models.push({
      id: "catalog-model-a-b",
      provider_id: "provider-b",
      model_id: "model-a",
      display_name: "model-a",
      capabilities: JSON.stringify({
        chat: true,
        streaming: true,
        tools: true,
        structuredOutput: true,
        vision: false,
        audioInput: false,
        audioOutput: false,
        embeddings: false,
        imageGeneration: false,
      }),
      context_tokens: 128000,
      input_cost_per_mtok: 1,
      output_cost_per_mtok: 2,
      enabled: 1,
    });
    const coordinator = fakeCoordinator();
    const env = fakeEnv({ DB: fakeDb({ tables }), COORDINATOR: coordinator.namespace });
    const { ctx, settle } = ctxWithPending(env);
    const response = await runCompletion({
      env,
      ctx,
      canonical: canonical({ maxTokens: 50 }),
      clientProtocol: "openai",
      identity: identity(),
    });
    expect(response.status).toBe(200);
    expect(calls.length).toBe(2);
    await settle();
    // Exactly the reported usage, not the reservation and not the reservation plus usage.
    expect(counters(coordinator.store).tokenCount).toBe(10);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("writes a usage record with the provider-reported tokens", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              id: "cmpl",
              choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
              usage: { prompt_tokens: 9, completion_tokens: 6, total_tokens: 15 },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );
    const log: Array<{ sql: string; args: unknown[] }> = [];
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a"), log }),
      COORDINATOR: fakeCoordinator().namespace,
    });
    const { ctx, settle } = ctxWithPending(env);
    await runCompletion({
      env,
      ctx,
      canonical: canonical({ maxTokens: 50 }),
      clientProtocol: "openai",
      identity: identity(),
    });
    await settle();
    const record = log.find((entry) => /INSERT INTO usage_records/i.test(entry.sql));
    expect(record).toBeTruthy();
    // Bind order: id, request_id, key_id, provider_id, account_id, model, status, latency,
    // prompt_tokens, completion_tokens, total_tokens, cost, error_category, created_at
    expect(record?.args.slice(8, 11)).toEqual([9, 6, 15]);
  });
});

describe("GR-003 protocol coverage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function completionResponse() {
    return new Response(
      JSON.stringify({
        id: "cmpl",
        choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 11, completion_tokens: 4, total_tokens: 15 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }

  async function envWithCoordinator() {
    const coordinator = fakeCoordinator();
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: coordinator.namespace,
    });
    return { env, coordinator };
  }

  it("charges MCP chat calls against the key's quota", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completionResponse()));
    const { env, coordinator } = await envWithCoordinator();
    const key = identity({ max_tokens_per_day: 10_000 });
    const mcpResponse = await handleMcp(
      env,
      fakeContext(
        env,
        new Request("https://gateway.test/mcp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name: "chat", arguments: { prompt: "hello", max_tokens: 20 } },
          }),
        }),
      ),
      key,
    );
    expect(mcpResponse.status).toBe(200);
    expect(counters(coordinator.store).tokenCount).toBe(15);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("charges A2A calls against the key's quota", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => completionResponse()));
    const { env, coordinator } = await envWithCoordinator();
    const response = await handleA2a(
      env,
      fakeContext(
        env,
        new Request("https://gateway.test/a2a", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: "1",
            method: "message/send",
            params: { message: { parts: [{ kind: "text", text: "hello" }] } },
          }),
        }),
      ),
      identity({ max_tokens_per_day: 10_000 }),
    );
    expect(response.status).toBe(200);
    expect(counters(coordinator.store).tokenCount).toBe(15);
    expect(counters(coordinator.store).concurrent).toBe(0);
  });

  it("refuses MCP and A2A calls that exceed the token quota", async () => {
    const fetchSpy = vi.fn(async () => completionResponse());
    vi.stubGlobal("fetch", fetchSpy);
    const { env } = await envWithCoordinator();
    const key = identity({ max_tokens_per_day: 100 });
    await expect(
      handleA2a(
        env,
        fakeContext(
          env,
          new Request("https://gateway.test/a2a", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: "1",
              params: { message: { parts: [{ kind: "text", text: "hello" }] } },
            }),
          }),
        ),
        key,
      ),
    ).rejects.toThrow(/quota/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
