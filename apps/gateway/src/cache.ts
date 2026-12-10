import type { CanonicalRequest } from "@glitchroute/shared";
import { allSettings } from "@glitchroute/storage";
import type { Env } from "./env";

/**
 * Exact-match response cache. Keyed on the canonical request, so only byte-identical prompts (same
 * model, messages, sampling knobs) share an entry. Deliberately not semantic: a near-miss must
 * never be served a stale answer.
 */

export interface CachePolicy {
  enabled: boolean;
  ttlSeconds: number;
}

interface CacheEntry {
  status: number;
  contentType: string;
  body: string;
  createdAt: number;
  hits: number;
}

const CACHE_PREFIX = "resp:";

export async function cachePolicy(env: Env): Promise<CachePolicy> {
  const settings = await allSettings(env.DB);
  return {
    enabled: settings["cache.enabled"] !== "false",
    ttlSeconds: Math.max(30, Math.min(86_400, Number(settings["cache.ttl_seconds"] ?? 900))),
  };
}

/** Requests that must never be cached: streaming, tool calls, or anything explicitly opting out. */
export function isCacheable(canonical: CanonicalRequest, headers: Headers): boolean {
  if (canonical.stream) return false;
  if (canonical.tools && canonical.tools.length > 0) return false;
  const bypass = headers.get("cache-control") ?? "";
  if (/no-store|no-cache/i.test(bypass)) return false;
  return true;
}

function canonicalPayload(canonical: CanonicalRequest): string {
  return JSON.stringify({
    model: canonical.model,
    messages: canonical.messages.map((message) => ({ role: message.role, content: message.content })),
    temperature: canonical.temperature ?? null,
    topP: canonical.topP ?? null,
    maxTokens: canonical.maxTokens ?? null,
    stop: canonical.stop ?? null,
    responseFormat: canonical.responseFormat ?? null,
  });
}

export async function cacheKey(canonical: CanonicalRequest, scope: string): Promise<string> {
  const data = new TextEncoder().encode(`${scope}\u0000${canonicalPayload(canonical)}`);
  const digest = await crypto.subtle.digest("SHA-256", data);
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${CACHE_PREFIX}${hex}`;
}

export async function readCached(env: Env, key: string): Promise<Response | null> {
  const raw = await env.CACHE.get(key, "json");
  if (!raw) return null;
  const entry = raw as CacheEntry;
  const headers = new Headers({
    "content-type": entry.contentType,
    "x-glitchroute-cache": "hit",
    "x-glitchroute-cached-at": new Date(entry.createdAt).toISOString(),
  });
  return new Response(entry.body, { status: entry.status, headers });
}

export async function writeCached(env: Env, key: string, response: Response, ttlSeconds: number): Promise<void> {
  const clone = response.clone();
  const body = await clone.text();
  if (!body || body.length > 512_000) return;
  const entry: CacheEntry = {
    status: clone.status,
    contentType: clone.headers.get("content-type") ?? "application/json",
    body,
    createdAt: Date.now(),
    hits: 0,
  };
  await env.CACHE.put(key, JSON.stringify(entry), { expirationTtl: ttlSeconds });
}

export async function purgeCache(env: Env): Promise<number> {
  let cursor: string | undefined;
  let removed = 0;
  do {
    const page = await env.CACHE.list({ prefix: CACHE_PREFIX, cursor });
    await Promise.all(page.keys.map((key) => env.CACHE.delete(key.name)));
    removed += page.keys.length;
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return removed;
}
