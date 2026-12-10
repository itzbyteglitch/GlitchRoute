import { describe, expect, it } from "vitest";
import type { CanonicalRequest } from "@glitchroute/shared";
import { cacheKey, isCacheable, purgeCache, readCached, writeCached } from "../apps/gateway/src/cache";
import type { Env } from "../apps/gateway/src/env";

/** Minimal KV stand-in: the platform primitive is stubbed, the cache logic is real. */
function kvStub() {
  const store = new Map<string, string>();
  const ttl = new Map<string, number>();
  const kv = {
    get: async (key: string, type?: string) => {
      const value = store.get(key);
      if (value == null) return null;
      return type === "json" ? JSON.parse(value) : value;
    },
    put: async (key: string, value: string, options?: { expirationTtl?: number }) => {
      store.set(key, value);
      if (options?.expirationTtl) ttl.set(key, options.expirationTtl);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
    list: async ({ prefix }: { prefix?: string }) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix ?? "")).map((name) => ({ name })),
      list_complete: true,
      cursor: undefined,
    }),
  };
  return { kv, store, ttl };
}

function request(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
  return {
    model: "auto",
    messages: [{ role: "user", content: "hello" }],
    stream: false,
    ...overrides,
  } as CanonicalRequest;
}

function envWith(kv: unknown): Env {
  return { CACHE: kv } as unknown as Env;
}

describe("response cache", () => {
  it("keys identical requests together and different prompts apart", async () => {
    const a = await cacheKey(request(), "key-1");
    const b = await cacheKey(request(), "key-1");
    const otherPrompt = await cacheKey(request({ messages: [{ role: "user", content: "hi" }] }), "key-1");
    const otherKey = await cacheKey(request(), "key-2");
    expect(a).toBe(b);
    expect(a).not.toBe(otherPrompt);
    expect(a).not.toBe(otherKey);
    expect(a.startsWith("resp:")).toBe(true);
  });

  it("stores a response and serves it back as a hit", async () => {
    const { kv, ttl } = kvStub();
    const env = envWith(kv);
    const key = await cacheKey(request(), "key-1");
    const upstream = new Response(JSON.stringify({ choices: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    await writeCached(env, key, upstream, 120);

    const cached = await readCached(env, key);
    expect(cached?.status).toBe(200);
    expect(cached?.headers.get("x-glitchroute-cache")).toBe("hit");
    expect(await cached?.json()).toEqual({ choices: [] });
    expect(ttl.get(key)).toBe(120);
  });

  it("misses on an unknown key", async () => {
    const { kv } = kvStub();
    expect(await readCached(envWith(kv), "resp:missing")).toBeNull();
  });

  it("never caches streaming or tool-calling requests, or explicit opt-outs", () => {
    expect(isCacheable(request(), new Headers())).toBe(true);
    expect(isCacheable(request({ stream: true }), new Headers())).toBe(false);
    expect(isCacheable(request({ tools: [{ name: "lookup" }] as never }), new Headers())).toBe(false);
    expect(isCacheable(request(), new Headers({ "cache-control": "no-store" }))).toBe(false);
  });

  it("purges every cached entry", async () => {
    const { kv, store } = kvStub();
    const env = envWith(kv);
    await writeCached(env, await cacheKey(request(), "k"), new Response("{}"), 60);
    await writeCached(env, await cacheKey(request({ model: "auto/cheap" }), "k"), new Response("{}"), 60);
    expect(store.size).toBe(2);
    expect(await purgeCache(env)).toBe(2);
    expect(store.size).toBe(0);
  });
});
