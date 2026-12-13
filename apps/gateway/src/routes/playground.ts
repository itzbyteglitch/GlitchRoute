import {
  GatewayError,
  asObject,
  decryptSecret,
  encryptSecret,
  optionalString,
  requireString,
} from "@glitchroute/shared";
import { parseOpenAiChat } from "@glitchroute/protocols";
import { assertSafeProviderUrl, safeFetch } from "@glitchroute/providers";
import {
  createPlaygroundEndpoint,
  deletePlaygroundEndpoint,
  getPlaygroundEndpoint,
  listModels,
  listPlaygroundEndpoints,
  listProviders,
  recordAudit,
  setPlaygroundEndpointCredential,
  setPlaygroundEndpointTest,
  updatePlaygroundEndpoint,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import { assertModelAllowed } from "../auth/client";
import type { Env, RequestContext } from "../env";
import { runCompletion } from "../execution/executor";
import { json, readJson } from "../http";
import { ensurePlaygroundKey, playgroundIdentity, playgroundKeyInfo, rotatePlaygroundKey } from "../services/playground";

function endpointId(path: string, suffix = ""): string | null {
  const match = new RegExp(`^/admin/api/playground/endpoints/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

function readHeaders(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw !== "string") continue;
    const name = key.trim().toLowerCase();
    if (!/^[a-z0-9-]{1,64}$/.test(name)) throw GatewayError.badRequest(`"${key}" is not a valid header name`);
    // Credentials travel in the credential store, never in the header bag.
    if (["authorization", "x-api-key", "x-goog-api-key", "cookie"].includes(name)) {
      throw GatewayError.badRequest(`"${key}" belongs in the API key field, not in custom headers`);
    }
    out[name] = raw.slice(0, 2000);
  }
  if (Object.keys(out).length > 20) throw GatewayError.badRequest("Too many custom headers");
  return out;
}

async function baseUrlFrom(value: unknown): Promise<string> {
  const raw = requireString(value, "baseUrl", { min: 8, max: 500 });
  const url = await assertSafeProviderUrl(raw);
  return url.toString().replace(/\/+$/, "");
}

async function credentialFor(env: Env, id: string): Promise<string | null> {
  const row = await getPlaygroundEndpoint(env.DB, id);
  if (!row?.credential_ciphertext) return null;
  return decryptSecret(row.credential_ciphertext, env.ENCRYPTION_KEY);
}

function authHeaders(protocol: string, credential: string | null, custom: Record<string, string>) {
  const headers = new Headers({ "content-type": "application/json", ...custom });
  if (!credential) return headers;
  if (protocol === "anthropic") {
    headers.set("x-api-key", credential);
    headers.set("anthropic-version", "2023-06-01");
  } else if (protocol === "gemini") {
    headers.set("x-goog-api-key", credential);
  } else {
    headers.set("authorization", `Bearer ${credential}`);
  }
  return headers;
}

/** Turns a provider's /models payload into the same shape the playground uses for GlitchRoute. */
function normaliseModelList(payload: unknown) {
  const record = payload as { data?: unknown; models?: unknown } | null;
  const list = Array.isArray(record?.data) ? record.data : Array.isArray(record?.models) ? record.models : [];
  return list
    .map((entry) => {
      const item = entry as Record<string, unknown>;
      const id = typeof item.id === "string" ? item.id : typeof item.name === "string" ? item.name : null;
      if (!id) return null;
      return { id: id.replace(/^models\//, ""), provider: null, freeTier: null, freeConfidence: "unknown", capabilities: null, contextTokens: null };
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export async function handlePlaygroundRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/playground" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const [key, endpoints] = await Promise.all([playgroundKeyInfo(env), listPlaygroundEndpoints(env.DB)]);
    return json({
      // Derived from the request so the playground always points at the installation serving it.
      baseUrl: ctx.url.origin,
      defaultEndpoint: { name: "This installation", baseUrl: ctx.url.origin, protocol: "openai" },
      key,
      endpoints,
      protocols: ["openai"],
    });
  }

  if (path === "/admin/api/playground/key/rotate" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const { keyId } = await rotatePlaygroundKey(env);
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "playground.key_rotated",
      target: keyId,
      detail: {},
    });
    return json({ ok: true, key: await playgroundKeyInfo(env) });
  }

  if (path === "/admin/api/playground/models" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const [models, providers] = await Promise.all([listModels(env.DB), listProviders(env.DB)]);
    const providerNames = new Map(providers.map((provider) => [provider.id, provider.name]));
    return json({
      object: "list",
      data: models
        .filter((model) => Boolean(model.enabled))
        .map((model) => ({
          id: model.model_id,
          provider: providerNames.get(model.provider_id) ?? null,
          providerId: model.provider_id,
          capabilities: model.capabilities,
          contextTokens: model.context_tokens,
          freeTier: model.free_tier,
          freeConfidence: model.free_confidence,
          inputCostPerMTok: model.input_cost_per_mtok,
          outputCostPerMTok: model.output_cost_per_mtok,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    });
  }

  if (path === "/admin/api/playground/chat" && method === "POST") {
    await requireAdmin(env, ctx.request);
    // The session proves who is asking; the playground key still pays the rate limit and usage.
    await ensurePlaygroundKey(env);
    const identity = await playgroundIdentity(env);
    const body = asObject(await readJson(ctx.request));
    const canonical = parseOpenAiChat(body);
    assertModelAllowed(identity, canonical.model);
    return runCompletion({ env, ctx, canonical, clientProtocol: "openai", identity });
  }

  if (path === "/admin/api/playground/endpoints" && method === "GET") {
    await requireAdmin(env, ctx.request);
    return json({ endpoints: await listPlaygroundEndpoints(env.DB) });
  }

  if (path === "/admin/api/playground/endpoints" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const row = await createPlaygroundEndpoint(env.DB, {
      name: requireString(body.name, "name", { min: 1, max: 120 }),
      baseUrl: await baseUrlFrom(body.baseUrl),
      protocol: optionalString(body.protocol, "protocol", 20) ?? "openai",
      defaultModel: optionalString(body.defaultModel, "defaultModel", 200) ?? null,
      headers: readHeaders(body.headers),
    });
    await recordAudit(env.DB, { actor: admin.email, action: "playground.endpoint_created", target: row.name, detail: {} });
    return json({ id: row.id }, 201);
  }

  const id = endpointId(path);
  if (id && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const ok = await updatePlaygroundEndpoint(env.DB, id, {
      name: optionalString(body.name, "name", 120),
      baseUrl: body.baseUrl === undefined ? undefined : await baseUrlFrom(body.baseUrl),
      protocol: optionalString(body.protocol, "protocol", 20),
      defaultModel:
        body.defaultModel === null ? null : optionalString(body.defaultModel, "defaultModel", 200),
      headers: body.headers === undefined ? undefined : readHeaders(body.headers),
    });
    if (!ok) throw GatewayError.notFound("Endpoint not found");
    await recordAudit(env.DB, { actor: admin.email, action: "playground.endpoint_updated", target: id, detail: {} });
    return json({ ok: true });
  }

  if (id && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    const existing = await getPlaygroundEndpoint(env.DB, id);
    if (!existing) throw GatewayError.notFound("Endpoint not found");
    await deletePlaygroundEndpoint(env.DB, id);
    await recordAudit(env.DB, { actor: admin.email, action: "playground.endpoint_deleted", target: existing.name, detail: {} });
    return json({ ok: true });
  }

  const credentialId = endpointId(path, "/credential");
  if (credentialId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const existing = await getPlaygroundEndpoint(env.DB, credentialId);
    if (!existing) throw GatewayError.notFound("Endpoint not found");
    const body = asObject(await readJson(ctx.request));
    const apiKey = requireString(body.apiKey, "apiKey", { min: 1, max: 8000 });
    await setPlaygroundEndpointCredential(env.DB, credentialId, await encryptSecret(apiKey, env.ENCRYPTION_KEY));
    return json({ ok: true, hasCredential: true });
  }

  if (credentialId && method === "DELETE") {
    await requireAdmin(env, ctx.request);
    await setPlaygroundEndpointCredential(env.DB, credentialId, null);
    return json({ ok: true, hasCredential: false });
  }

  const testId = endpointId(path, "/test");
  if (testId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const row = await getPlaygroundEndpoint(env.DB, testId);
    if (!row) throw GatewayError.notFound("Endpoint not found");
    try {
      const credential = await credentialFor(env, testId);
      const response = await safeFetch(`${row.base_url}/models`, {
        headers: authHeaders(row.protocol, credential, JSON.parse(row.headers ?? "{}")),
        signal: AbortSignal.timeout(10_000),
      });
      await setPlaygroundEndpointTest(env.DB, testId, response.ok ? "ok" : `HTTP ${response.status}`);
      return json({ ok: response.ok, status: response.status });
    } catch (error) {
      const message = error instanceof Error ? error.message : "Connection failed";
      await setPlaygroundEndpointTest(env.DB, testId, `error: ${message.slice(0, 80)}`);
      return json({ ok: false, error: message }, 200);
    }
  }

  const modelsId = endpointId(path, "/models");
  if (modelsId && method === "GET") {
    await requireAdmin(env, ctx.request);
    const row = await getPlaygroundEndpoint(env.DB, modelsId);
    if (!row) throw GatewayError.notFound("Endpoint not found");
    const credential = await credentialFor(env, modelsId);
    try {
      const response = await safeFetch(`${row.base_url}/models`, {
        headers: authHeaders(row.protocol, credential, JSON.parse(row.headers ?? "{}")),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) {
        return json({ error: `The endpoint answered ${response.status}. Check the URL and key.` }, 200);
      }
      return json({ object: "list", data: normaliseModelList(await response.json()) });
    } catch (error) {
      const message = error instanceof Error ? error.message : "The endpoint could not be reached";
      return json({ error: message }, 200);
    }
  }

  const chatId = endpointId(path, "/chat");
  if (chatId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const row = await getPlaygroundEndpoint(env.DB, chatId);
    if (!row) throw GatewayError.notFound("Endpoint not found");
    const credential = await credentialFor(env, chatId);
    if (!credential) {
      throw GatewayError.badRequest("This endpoint has no saved credential. Send the request directly from the browser instead.");
    }
    const body = await readJson(ctx.request);
    const upstream = await safeFetch(`${row.base_url}/chat/completions`, {
      method: "POST",
      headers: authHeaders(row.protocol, credential, JSON.parse(row.headers ?? "{}")),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "no-store",
      },
    });
  }

  return null;
}
