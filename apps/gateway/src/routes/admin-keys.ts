import {
  CLIENT_KEY_PREFIX,
  GatewayError,
  asObject,
  generateClientKey,
  optionalBoolean,
  optionalNumber,
  optionalString,
  optionalStringArray,
  requireString,
} from "@glitchroute/shared";
import {
  createApiKey,
  deleteApiKey,
  getApiKeyById,
  listApiKeys,
  recordAudit,
  renameApiKey,
  revokeApiKey,
  setApiKeyEnabled,
  setApiKeyExpiry,
  updateApiKeyPolicy,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";

function keyIdFromPath(path: string, suffix = ""): string | null {
  const match = new RegExp(`^/admin/api/api-keys/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

function readPolicy(body: Record<string, unknown>) {
  return {
    allowed_models: optionalStringArray(body.allowedModels, "allowedModels") ?? null,
    allowed_combos: optionalStringArray(body.allowedCombos, "allowedCombos") ?? null,
    max_requests_per_minute: optionalNumber(body.maxRequestsPerMinute, "maxRequestsPerMinute", 1, 100_000) ?? null,
    max_requests_per_day: optionalNumber(body.maxRequestsPerDay, "maxRequestsPerDay", 1, 10_000_000) ?? null,
    max_tokens_per_day: optionalNumber(body.maxTokensPerDay, "maxTokensPerDay", 1, 1_000_000_000) ?? null,
    max_concurrent: optionalNumber(body.maxConcurrent, "maxConcurrent", 1, 10_000) ?? null,
  };
}

export async function handleKeyRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/api-keys" && method === "GET") {
    await requireAdmin(env, ctx.request);
    return json({ keys: await listApiKeys(env.DB) });
  }

  if (path === "/admin/api/api-keys" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const name = requireString(body.name, "name", { max: 120 });
    const expiresInDays = optionalNumber(body.expiresInDays, "expiresInDays", 1, 3650);
    const generated = await generateClientKey(CLIENT_KEY_PREFIX);
    await createApiKey(env.DB, {
      name,
      keyId: generated.keyId,
      keyHash: generated.keyHash,
      keyPrefix: generated.keyPrefix,
      expiresAt: expiresInDays ? new Date(Date.now() + expiresInDays * 864e5).toISOString() : null,
      policy: readPolicy(body),
    });
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "api_key.created",
      target: name,
      detail: { keyId: generated.keyId, expiresInDays: expiresInDays ?? null },
    });
    return json(
      {
        id: generated.keyId,
        name,
        key: generated.key,
        message: "Store this key now. It will never be shown again.",
      },
      201,
    );
  }

  const id = keyIdFromPath(path);
  if (id && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const existing = await getApiKeyById(env.DB, id);
    if (!existing) throw GatewayError.notFound("API key not found");
    if (typeof body.name === "string") await renameApiKey(env.DB, id, body.name.trim().slice(0, 120));
    const enabled = optionalBoolean(body.enabled, "enabled");
    if (enabled !== undefined) await setApiKeyEnabled(env.DB, id, enabled);
    if (body.expiresAt !== undefined) {
      await setApiKeyExpiry(env.DB, id, optionalString(body.expiresAt, "expiresAt") ?? null);
    }
    if (
      body.allowedModels !== undefined ||
      body.allowedCombos !== undefined ||
      body.maxRequestsPerMinute !== undefined ||
      body.maxRequestsPerDay !== undefined ||
      body.maxTokensPerDay !== undefined ||
      body.maxConcurrent !== undefined
    ) {
      await updateApiKeyPolicy(env.DB, id, readPolicy(body));
    }
    await recordAudit(env.DB, { actor: admin.email, action: "api_key.updated", target: existing.name });
    return json({ ok: true });
  }

  if (id && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    const existing = await getApiKeyById(env.DB, id);
    if (!existing) throw GatewayError.notFound("API key not found");
    await deleteApiKey(env.DB, id);
    await recordAudit(env.DB, { actor: admin.email, action: "api_key.deleted", target: existing.name });
    return json({ ok: true });
  }

  const revokeId = keyIdFromPath(path, "/revoke");
  if (revokeId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const existing = await getApiKeyById(env.DB, revokeId);
    if (!existing) throw GatewayError.notFound("API key not found");
    await revokeApiKey(env.DB, revokeId);
    await recordAudit(env.DB, { actor: admin.email, action: "api_key.revoked", target: existing.name });
    return json({ ok: true });
  }

  const rotateId = keyIdFromPath(path, "/rotate");
  if (rotateId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const existing = await getApiKeyById(env.DB, rotateId);
    if (!existing) throw GatewayError.notFound("API key not found");
    const body = asObject(await readJson(ctx.request).catch(() => ({})));
    const generated = await generateClientKey(CLIENT_KEY_PREFIX);
    await revokeApiKey(env.DB, rotateId);
    await createApiKey(env.DB, {
      name: `${existing.name} (rotated ${new Date().toISOString().slice(0, 10)})`,
      keyId: generated.keyId,
      keyHash: generated.keyHash,
      keyPrefix: generated.keyPrefix,
      expiresAt: existing.expires_at,
      policy: readPolicy(body),
    });
    await recordAudit(env.DB, { actor: admin.email, action: "api_key.rotated", target: existing.name });
    return json({
      id: generated.keyId,
      key: generated.key,
      message: "The previous key was revoked. Store this new key now.",
    });
  }

  return null;
}
