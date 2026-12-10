import { GatewayError, asObject, decryptSecret, encryptSecret, optionalString, requireString } from "@glitchroute/shared";
import {
  buildAuthorizationUrl,
  oauthStateFingerprint,
  oauthStateToken,
  pkceVerifier,
} from "@glitchroute/providers";
import {
  createAccount,
  createCredential,
  getAccount,
  getProvider,
  listAccounts,
  listModels,
  recordAudit,
  updateAccount,
  updateCredential,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import { clearCooldown, setCooldown } from "../coordination";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import {
  credentialForAccount,
  definitionForProvider,
  discoverModels,
  exchangeOauthCode,
  oauthCredentials,
  testConnectivity,
} from "../services/providers";
import { pathId } from "./admin-providers";

export async function handleCredentialRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  const credentialAccountId = pathId(path, "/admin/api/accounts", "/credential");
  if (credentialAccountId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const account = await getAccount(env.DB, credentialAccountId);
    if (!account) throw GatewayError.notFound("Account not found");
    const body = asObject(await readJson(ctx.request));
    const apiKey = requireString(body.apiKey, "apiKey", { min: 8, max: 8000 });
    const ciphertext = await encryptSecret(apiKey, env.ENCRYPTION_KEY);
    if (account.credential_id) {
      await updateCredential(env.DB, account.credential_id, {
        ciphertext,
        refreshCiphertext: null,
        expiresAt: null,
      });
    } else {
      const credentialId = await createCredential(env.DB, {
        providerId: account.provider_id,
        accountId: account.id,
        kind: "api_key",
        ciphertext,
      });
      await updateAccount(env.DB, account.id, { credentialId, healthy: true, backoffLevel: 0 });
      await clearCooldown(env, account.provider_id, account.id);
    }
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.credential_set",
      target: account.label,
    });
    return json({ ok: true });
  }

  const testAccountId = pathId(path, "/admin/api/accounts", "/test");
  if (testAccountId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const account = await getAccount(env.DB, testAccountId);
    if (!account) throw GatewayError.notFound("Account not found");
    const providerRow = await getProvider(env.DB, account.provider_id);
    if (!providerRow) throw GatewayError.notFound("Provider not found");
    const models = await listModels(env.DB, providerRow.id);
    const model = models.find((m) => m.enabled) ?? models[0];
    if (!model) throw GatewayError.badRequest("Add a model for this provider before testing");
    const credential = await credentialForAccount(env, providerRow, account);
    const definition = definitionForProvider(providerRow);
    const result = await testConnectivity(
      env,
      providerRow,
      {
        providerId: providerRow.id,
        providerName: providerRow.name,
        accountId: account.id,
        model: model.model_id,
        upstreamModel: model.model_id,
        protocol: definition.protocol,
        baseUrl: providerRow.base_url,
        priority: account.priority,
        weight: account.weight,
        capabilities: JSON.parse(model.capabilities),
        contextTokens: model.context_tokens,
        inputCostPerMTok: model.input_cost_per_mtok,
        outputCostPerMTok: model.output_cost_per_mtok,
        healthy: true,
      },
      credential,
    );
    await updateAccount(env.DB, account.id, {
      healthy: result.ok,
      latencyMs: result.latencyMs,
      cooldownUntil: result.ok ? null : Date.now() + 60_000,
      backoffLevel: result.ok ? 0 : (account.backoff_level ?? 0) + 1,
    });
    if (result.ok) {
      await clearCooldown(env, providerRow.id, account.id);
    } else {
      await setCooldown(env, providerRow.id, account.id, 60_000);
    }
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.connection_tested",
      target: account.label,
      detail: { ok: result.ok, status: result.status },
    });
    return json(result);
  }

  const discoverProviderId = pathId(path, "/admin/api/providers", "/discover");
  if (discoverProviderId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const providerRow = await getProvider(env.DB, discoverProviderId);
    if (!providerRow) throw GatewayError.notFound("Provider not found");
    const accounts = await listAccounts(env.DB, providerRow.id);
    const account = accounts.find((a) => a.credential_id);
    if (!account) throw GatewayError.badRequest("Add a credential before discovering models");
    const credential = await credentialForAccount(env, providerRow, account);
    const result = await discoverModels(env, providerRow, credential);
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.models_discovered",
      target: providerRow.name,
      detail: { added: result.added, discovered: result.discovered.length },
    });
    return json(result);
  }

  const oauthStartProviderId = pathId(path, "/admin/api/providers", "/oauth/start");
  if (oauthStartProviderId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const providerRow = await getProvider(env.DB, oauthStartProviderId);
    if (!providerRow) throw GatewayError.notFound("Provider not found");
    const definition = definitionForProvider(providerRow);
    if (!definition.oauth) throw GatewayError.badRequest("This provider does not support OAuth");
    const body = asObject(await readJson(ctx.request));
    const oauth = oauthCredentials(env, definition);
    const clientId = optionalString(body.clientId, "clientId") ?? oauth?.clientId;
    if (!clientId) {
      throw GatewayError.badRequest(
        `OAuth requires a client ID. Set the ${definition.oauth.clientIdEnv ?? "client ID"} Worker secret or provide clientId.`,
      );
    }
    const state = await oauthStateToken();
    const verifier = definition.oauth.usePkce ? await pkceVerifier() : undefined;
    const baseUrl = env.PUBLIC_BASE_URL ?? ctx.url.origin;
    const redirectUri = `${baseUrl}/admin/api/oauth/callback`;
    const authorizeUrl = await buildAuthorizationUrl({
      config: definition.oauth,
      clientId,
      redirectUri,
      state,
      verifier,
    });
    await env.DB.prepare(
      `INSERT INTO oauth_accounts (id, provider_id, account_id, state_hash, code_verifier, redirect_uri, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        crypto.randomUUID(),
        providerRow.id,
        optionalString(body.accountId, "accountId") ?? null,
        await oauthStateFingerprint(state),
        verifier ? await encryptSecret(verifier, env.ENCRYPTION_KEY) : null,
        redirectUri,
        new Date().toISOString(),
        new Date(Date.now() + 10 * 60_000).toISOString(),
      )
      .run();
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.oauth_started",
      target: providerRow.name,
    });
    return json({ authorizeUrl });
  }

  if (path === "/admin/api/oauth/callback" && method === "GET") {
    const state = ctx.url.searchParams.get("state") ?? "";
    const code = ctx.url.searchParams.get("code") ?? "";
    const error = ctx.url.searchParams.get("error");
    if (error) throw GatewayError.badRequest(`OAuth provider returned: ${error}`);
    if (!state || !code) throw GatewayError.badRequest("Missing OAuth state or code");
    const stateHash = await oauthStateFingerprint(state);
    const pending = await env.DB.prepare(
      "SELECT * FROM oauth_accounts WHERE state_hash = ? AND consumed_at IS NULL",
    )
      .bind(stateHash)
      .first<Record<string, unknown>>();
    if (!pending) throw GatewayError.forbidden("Unknown or already used OAuth state");
    if (Date.parse(String(pending.expires_at)) <= Date.now()) {
      throw GatewayError.forbidden("OAuth state expired; start the flow again");
    }
    const providerRow = await getProvider(env.DB, String(pending.provider_id));
    if (!providerRow) throw GatewayError.notFound("Provider not found");
    const verifier = pending.code_verifier
      ? await decryptSecret(String(pending.code_verifier), env.ENCRYPTION_KEY)
      : undefined;
    const token = await exchangeOauthCode(env, providerRow, {
      code,
      redirectUri: String(pending.redirect_uri),
      verifier,
    });
    const expiresAt = token.expires_in
      ? new Date(Date.now() + token.expires_in * 1000).toISOString()
      : null;
    let accountId = pending.account_id ? String(pending.account_id) : null;
    if (!accountId) {
      accountId = await createAccount(env.DB, {
        providerId: providerRow.id,
        label: `${providerRow.name} OAuth`,
        authKind: "oauth",
      });
    }
    const credentialId = await createCredential(env.DB, {
      providerId: providerRow.id,
      accountId,
      kind: "oauth",
      ciphertext: await encryptSecret(token.access_token, env.ENCRYPTION_KEY),
      refreshCiphertext: token.refresh_token
        ? await encryptSecret(token.refresh_token, env.ENCRYPTION_KEY)
        : null,
      expiresAt,
      scopes: token.scope ?? null,
    });
    await updateAccount(env.DB, accountId, { credentialId, healthy: true, backoffLevel: 0 });
    await env.DB.prepare("UPDATE oauth_accounts SET consumed_at = ? WHERE state_hash = ?")
      .bind(new Date().toISOString(), stateHash)
      .run();
    await recordAudit(env.DB, {
      actor: "oauth",
      action: "provider.oauth_completed",
      target: providerRow.name,
    });
    return Response.redirect(
      `${env.PUBLIC_BASE_URL ?? ctx.url.origin}/providers?oauth=success`,
      302,
    );
  }

  return null;
}
