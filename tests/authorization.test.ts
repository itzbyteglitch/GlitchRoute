import { afterEach, describe, expect, it, vi } from "vitest";
import { assertIdentifierAllowed, assertRouteAllowed } from "../apps/gateway/src/auth/policy";
import { runCompletion } from "../apps/gateway/src/execution/executor";
import { fakeContext, fakeCoordinator, fakeDb, fakeEnv, identity, routingTables } from "./fakes";
import { candidate } from "./fixtures";
import { handleMessages } from "../apps/gateway/src/routes/anthropic";
import { handleGeminiModelRoute } from "../apps/gateway/src/routes/gemini";
import { handleMcp, handleA2a } from "../apps/gateway/src/routes/mcp";
import { resolveRoute } from "@glitchroute/core";
import type { ResolvedRoute } from "@glitchroute/core";

/**
 * GR-001 regression suite: an API key's model and combo restrictions must hold for every protocol,
 * every alias, every combo step and `auto` — and must be enforced before any provider is contacted.
 */

function route(overrides: Partial<ResolvedRoute> = {}): ResolvedRoute {
  return {
    kind: "model",
    label: "gpt-4o",
    strategy: "priority",
    candidates: [candidate({ model: "gpt-4o", upstreamModel: "gpt-4o" })],
    ...overrides,
  };
}

describe("GR-001 explicit model restrictions", () => {
  it("rejects a model outside the allowlist", () => {
    const key = identity({ allowed_models: ["gpt-4o"] });
    expect(() => assertIdentifierAllowed(key, "claude-3-opus")).toThrow(/not permitted/);
  });

  it("accepts the model the key was granted", () => {
    const key = identity({ allowed_models: ["gpt-4o"] });
    expect(() => assertIdentifierAllowed(key, "gpt-4o")).not.toThrow();
  });

  it("matches names case-insensitively", () => {
    const key = identity({ allowed_models: ["GPT-4o"] });
    expect(() => assertIdentifierAllowed(key, "gpt-4o")).not.toThrow();
  });

  it("leaves an unrestricted key unrestricted", () => {
    const key = identity();
    expect(() => assertIdentifierAllowed(key, "anything-at-all")).not.toThrow();
  });

  it("treats an empty allowlist as unrestricted, as the API documents", () => {
    const key = identity({ allowed_models: [] });
    expect(() => assertIdentifierAllowed(key, "anything-at-all")).not.toThrow();
  });

  it("fails closed on a malformed policy", () => {
    const key = identity({ allowed_models: "gpt-4o" as unknown as string[] });
    expect(() => assertIdentifierAllowed(key, "gpt-4o")).toThrow(/malformed/);
    expect(() => assertRouteAllowed(key, route())).toThrow(/malformed/);
  });
});

describe("GR-001 combo restrictions", () => {
  it("rejects a combo the key was not granted", () => {
    const key = identity({ allowed_combos: ["fast"] });
    expect(() => assertRouteAllowed(key, route({ kind: "combo", label: "premium" }))).toThrow(/combo "premium"/);
  });

  it("accepts the combo the key was granted", () => {
    const key = identity({ allowed_combos: ["fast"] });
    expect(assertRouteAllowed(key, route({ kind: "combo", label: "fast" }))).toHaveLength(1);
  });

  it("enforces combos even when the model allowlist is empty", () => {
    // The reported bypass: allowed_models is empty, so a naive check returns early and every combo
    // becomes reachable.
    const key = identity({ allowed_models: [], allowed_combos: ["fast"] });
    expect(() => assertRouteAllowed(key, route({ kind: "combo", label: "premium" }))).toThrow(/combo "premium"/);
  });

  it("cannot reach a forbidden model through an allowed combo", () => {
    const key = identity({ allowed_models: ["gpt-4o"], allowed_combos: ["fast"] });
    const comboRoute = route({
      kind: "combo",
      label: "fast",
      candidates: [
        candidate({ model: "fast", upstreamModel: "gpt-4o" }),
        candidate({ model: "fast", upstreamModel: "claude-3-opus" }),
      ],
    });
    const permitted = assertRouteAllowed(key, comboRoute);
    expect(permitted.map((entry) => entry.upstreamModel)).toEqual(["gpt-4o"]);
  });

  it("rejects a combo whose every step is outside the model allowlist", () => {
    const key = identity({ allowed_models: ["gpt-4o"], allowed_combos: ["fast"] });
    const comboRoute = route({
      kind: "combo",
      label: "fast",
      candidates: [candidate({ model: "fast", upstreamModel: "claude-3-opus" })],
    });
    expect(() => assertRouteAllowed(key, comboRoute)).toThrow(/not permitted to use any model/);
  });
});

describe("GR-001 automatic routing", () => {
  it("filters auto candidates to the allowlist instead of rejecting auto outright", () => {
    const key = identity({ allowed_models: ["gpt-4o"] });
    const autoRoute = route({
      kind: "auto",
      label: "auto",
      candidates: [
        candidate({ upstreamModel: "gpt-4o" }),
        candidate({ upstreamModel: "claude-3-opus" }),
        candidate({ upstreamModel: "gemini-2.0-flash" }),
      ],
    });
    const permitted = assertRouteAllowed(key, autoRoute);
    expect(permitted.map((entry) => entry.upstreamModel)).toEqual(["gpt-4o"]);
  });

  it("fails when auto has no candidate inside the allowlist", () => {
    const key = identity({ allowed_models: ["gpt-4o"] });
    const autoRoute = route({
      kind: "auto",
      label: "auto",
      candidates: [candidate({ upstreamModel: "claude-3-opus" })],
    });
    expect(() => assertRouteAllowed(key, autoRoute)).toThrow(/not permitted/);
  });

  it("does not let a resolved candidate outside the policy through", () => {
    const key = identity({ allowed_models: ["gpt-4o"] });
    const resolved = resolveRoute({
      requestedModel: "auto",
      providers: [
        {
          id: "p1",
          name: "P1",
          baseUrl: "https://api.example.com",
          protocol: "openai",
          enabled: true,
          priority: 1,
          timeoutMs: 1000,
        },
      ],
      models: [
        {
          id: "m1",
          providerId: "p1",
          modelId: "claude-3-opus",
          displayName: "Claude",
          capabilities: {
            chat: true,
            streaming: true,
            tools: true,
            structuredOutput: true,
            vision: false,
            audioInput: false,
            audioOutput: false,
            embeddings: false,
            imageGeneration: false,
          },
          contextTokens: 1000,
          inputCostPerMTok: 1,
          outputCostPerMTok: 1,
          enabled: true,
        },
      ],
      accounts: [
        {
          id: "a1",
          providerId: "p1",
          label: "main",
          enabled: true,
          priority: 1,
          weight: 1,
          authKind: "api_key",
          credentialId: null,
          quotaTotal: null,
          quotaUsed: null,
          quotaResetAt: null,
          lastUsedAt: null,
          consecutiveUseCount: 0,
          backoffLevel: 0,
          healthy: true,
          cooldownUntil: null,
          latencyMs: null,
          cacheHitRate: null,
        },
      ],
      combos: [],
      defaultStrategy: "priority",
      estimatedPromptTokens: 10,
    });
    expect(resolved.candidates.length).toBeGreaterThan(0);
    expect(() => assertRouteAllowed(key, resolved)).toThrow(/not permitted/);
  });
});

describe("GR-001 enforcement before provider execution", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never calls a provider when the resolved route is outside the key's policy", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const coordinator = fakeCoordinator();
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: coordinator.namespace,
    });
    const key = identity({ allowed_models: ["some-other-model"] });

    await expect(
      runCompletion({
        env,
        ctx: fakeContext(env),
        canonical: {
          model: "auto",
          messages: [{ role: "user", content: "hello" }],
          stream: false,
          passthrough: {},
          requirements: {},
        },
        clientProtocol: "openai",
        identity: key,
      }),
    ).rejects.toThrow(/not permitted/);

    expect(fetchSpy).not.toHaveBeenCalled();
    const counters = await coordinator.instance.fetch(
      new Request("https://coordinator/acquire", {
        method: "POST",
        body: JSON.stringify({ perMinute: null, estimatedTokens: 0 }),
      }),
    );
    // Authorization failed before the reservation, so the request slot was never taken.
    expect(await counters.json()).toMatchObject({ ok: true, minuteUsed: 1 });
  });

  it("reaches the provider when the route is inside the key's policy", async () => {
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: "cmpl",
            choices: [{ message: { content: "hi" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    );
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: fakeCoordinator().namespace,
    });
    const key = identity({ allowed_models: ["model-a"] });

    const response = await runCompletion({
      env,
      ctx: fakeContext(env),
      canonical: {
        model: "auto",
        messages: [{ role: "user", content: "hello" }],
        stream: false,
        passthrough: {},
        requirements: {},
      },
      clientProtocol: "openai",
      identity: key,
    });
    expect(response.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("GR-001 protocol parity", () => {
  function jsonRequest(path: string, body: unknown) {
    return new Request(`https://gateway.test${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("blocks the Anthropic route for a model outside the allowlist", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({ DB: fakeDb({ tables: routingTables("model-a") }), COORDINATOR: fakeCoordinator().namespace });
    const key = identity({ allowed_models: ["gpt-4o"] });
    await expect(
      handleMessages(
        env,
        fakeContext(
          env,
          jsonRequest("/v1/messages", {
            model: "claude-3-opus",
            max_tokens: 10,
            messages: [{ role: "user", content: "hello" }],
          }),
        ),
        key,
      ),
    ).rejects.toThrow(/not permitted/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks the Anthropic route when auto resolves outside the allowlist", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({ DB: fakeDb({ tables: routingTables("model-a") }), COORDINATOR: fakeCoordinator().namespace });
    const key = identity({ allowed_models: ["gpt-4o"] });
    await expect(
      handleMessages(
        env,
        fakeContext(
          env,
          jsonRequest("/v1/messages", {
            model: "auto",
            max_tokens: 10,
            messages: [{ role: "user", content: "hello" }],
          }),
        ),
        key,
      ),
    ).rejects.toThrow(/not permitted/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks the Gemini route for a model outside the allowlist", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({ DB: fakeDb({ tables: routingTables("model-a") }), COORDINATOR: fakeCoordinator().namespace });
    const key = identity({ allowed_models: ["gpt-4o"] });
    await expect(
      handleGeminiModelRoute(
        env,
        fakeContext(
          env,
          jsonRequest("/v1beta/models/claude-3-opus:generateContent", { contents: [] }),
        ),
        key,
        "claude-3-opus",
        "generateContent",
      ),
    ).rejects.toThrow(/not permitted/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks the MCP chat tool for a model outside the allowlist", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({ DB: fakeDb({ tables: routingTables("model-a") }), COORDINATOR: fakeCoordinator().namespace });
    const key = identity({ allowed_models: ["gpt-4o"] });
    const response = await handleMcp(
      env,
      fakeContext(
        env,
        jsonRequest("/mcp", {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "chat", arguments: { prompt: "hello", model: "claude-3-opus" } },
        }),
      ),
      key,
    );
    const body = (await response.json()) as { result?: { isError?: boolean; content?: Array<{ text: string }> } };
    expect(JSON.stringify(body)).toMatch(/not permitted/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("blocks A2A for a model outside the allowlist", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({ DB: fakeDb({ tables: routingTables("model-a") }), COORDINATOR: fakeCoordinator().namespace });
    const key = identity({ allowed_models: ["gpt-4o"] });
    await expect(
      handleA2a(
        env,
        fakeContext(
          env,
          jsonRequest("/a2a", {
            jsonrpc: "2.0",
            id: "1",
            method: "message/send",
            params: { model: "claude-3-opus", message: { parts: [{ kind: "text", text: "hello" }] } },
          }),
        ),
        key,
      ),
    ).rejects.toThrow(/not permitted/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("applies the same gate to MCP and A2A because both run through runCompletion", async () => {
    // MCP `chat` and A2A `message/send` construct a canonical request and call runCompletion, which
    // is where the check lives; the routes themselves never bypass it.
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const env = fakeEnv({
      DB: fakeDb({ tables: routingTables("model-a") }),
      COORDINATOR: fakeCoordinator().namespace,
    });
    const key = identity({ allowed_models: ["some-other-model"] });
    for (const model of ["auto", "model-a"]) {
      await expect(
        runCompletion({
          env,
          ctx: fakeContext(env),
          canonical: {
            model,
            messages: [{ role: "user", content: "hello" }],
            stream: false,
            passthrough: {},
            requirements: {},
          },
          clientProtocol: "openai",
          identity: key,
        }),
      ).rejects.toThrow();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
