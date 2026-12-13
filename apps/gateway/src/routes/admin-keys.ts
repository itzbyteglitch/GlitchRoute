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
  getApiKeyPolicy,
  listApiKeys,
  recordAudit,
  renameApiKey,
  revokeApiKey,
  setApiKeyEnabled,
  setApiKeyExpiry,
  updateApiKeyPolicy,
  type ApiKeyPolicyPatch,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";

function keyIdFromPath(path: string, suffix = ""): string | null {
  const match = new RegExp(`^/admin/api/api-keys/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

const POLICY_FIELDS = {
  allowedModels: "allowed_models",
  allowedCombos: "allowed_combos",
  maxRequestsPerMinute: "max_requests_per_minute",
  maxRequestsPerDay: "max_requests_per_day",
  maxTokensPerDay: "max_tokens_per_day",
  maxConcurrent: "max_concurrent",
} as const;

/**
 * Reads only the policy fields the request actually names. An omitted field stays out of the patch,
 * which is what keeps a PATCH that changes one rate limit from clearing the model allowlist; an
 * explicit `null` clears a field. An empty list is accepted and means "no restriction", the same as
 * `null`, so a client cannot turn "deny everything" into an accidental no-op.
 */
function readPolicyPatch(body: Record<string, unknown>): ApiKeyPolicyPatch {
  const patch: ApiKeyPolicyPatch = {};
  const list = (key: string, value: unknown) =>
    value === null ? null : (optionalStringArray(value, key) ?? null);
  const number = (key: string, value: unknown, min: number, max: number) =>
    value === null ? null : (optionalNumber(value, key, min, max) ?? null);

  if ("allowedModels" in body) patch.allowed_models = list("allowedModels", body.allowedModels);
  if ("allowedCombos" in body) patch.allowed_combos = list("allowedCombos", body.allowedCombos);
  if ("maxRequestsPerMinute" in body) {
    patch.max_requests_per_minute = number("maxRequestsPerMinute", body.maxRequestsPerMinute, 1, 100_000);
  }
  if ("maxRequestsPerDay" in body) {
    patch.max_requests_per_day = number("maxRequestsPerDay", body.maxRequestsPerDay, 1, 10_000_000);
  }
  if ("maxTokensPerDay" in body) {
    patch.max_tokens_per_day = number("maxTokensPerDay", body.maxTokensPerDay, 1, 1_000_000_000);
  }
  if ("maxConcurrent" in body) {
    patch.max_concurrent = number("maxConcurrent", body.maxConcurrent, 1, 10_000);
  }
  return patch;
}

function hasPolicyFields(body: Record<string, unknown>): boolean {
  return Object.keys(POLICY_FIELDS).some((field) => field in body);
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
      policy: readPolicyPatch(body),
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
    if (hasPolicyFields(body)) {
      await updateApiKeyPolicy(env.DB, id, readPolicyPatch(body));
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
    // A rotation replaces the secret, not the policy: the replacement inherits every restriction of
    // the key it replaces unless the request names a field explicitly.
    const previous = await getApiKeyPolicy(env.DB, rotateId);
    const { key_id: _keyId, ...inherited } = previous;
    const generated = await generateClientKey(CLIENT_KEY_PREFIX);
    await revokeApiKey(env.DB, rotateId);
    await createApiKey(env.DB, {
      name: `${existing.name} (rotated ${new Date().toISOString().slice(0, 10)})`,
      keyId: generated.keyId,
      keyHash: generated.keyHash,
      keyPrefix: generated.keyPrefix,
      expiresAt: existing.expires_at,
      policy: { ...inherited, ...readPolicyPatch(body) },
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
