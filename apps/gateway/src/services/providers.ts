import {
  GatewayError,
  decryptSecret,
  encryptSecret,
  type Candidate,
} from "@glitchroute/shared";
import {
  CUSTOM_PROVIDER_ID,
  buildDiscoveryRequest,
  buildUpstreamRequest,
  exchangeAuthorizationCode,
  getProviderDefinition,
  parseDiscoveryModels,
  refreshAccessToken,
  type ProviderCredential,
  type ProviderDefinition,
} from "@glitchroute/providers";
import {
  getCredential,
  updateCredential,
  bulkUpsertModels,
  type CredentialRow,
  type ProviderRow,
} from "@glitchroute/storage";
import type { Env } from "../env";

/** Builds an adapter definition for a stored provider row (catalog or custom). */
export function definitionForProvider(row: ProviderRow): ProviderDefinition {
  const catalog = getProviderDefinition(row.catalog_id);
  if (catalog && catalog.id !== CUSTOM_PROVIDER_ID) {
    return {
      ...catalog,
      baseUrl: row.base_url,
      protocol: row.protocol,
      authKind: row.auth_kind,
      defaultHeaders: { ...catalog.defaultHeaders },
    };
  }
  return {
    id: CUSTOM_PROVIDER_ID,
    name: row.name,
    baseUrl: row.base_url,
    protocol: row.protocol,
    authKind: row.auth_kind,
    modelsPath: "/models",
    docsUrl: "",
    category: "community",
    supportsModelDiscovery: Boolean(row.supports_model_discovery),
    seedModels: [],
  };
}

export function oauthCredentials(env: Env, definition: ProviderDefinition) {
  const config = definition.oauth;
  if (!config) return null;
  const clientId = config.clientIdEnv ? (env as unknown as Record<string, string | undefined>)[config.clientIdEnv] : undefined;
  const clientSecret = config.clientSecretEnv
    ? (env as unknown as Record<string, string | undefined>)[config.clientSecretEnv]
    : undefined;
  if (!clientId) return null;
  return { config, clientId, clientSecret };
}

export async function credentialForAccount(
  env: Env,
  providerRow: ProviderRow,
  account: { credential_id: string | null },
): Promise<ProviderCredential> {
  if (!account.credential_id) return {};
  const credential = await getCredential(env.DB, account.credential_id);
  if (!credential) throw GatewayError.forbidden("Provider credential is missing");
  return materializeCredential(env, providerRow, credential);
}

async function materializeCredential(
  env: Env,
  providerRow: ProviderRow,
  credential: CredentialRow,
): Promise<ProviderCredential> {
  if (credential.kind === "api_key") {
    return { apiKey: await decryptSecret(credential.ciphertext, env.ENCRYPTION_KEY) };
  }
  const accessToken = await decryptSecret(credential.ciphertext, env.ENCRYPTION_KEY);
  const expiresAt = credential.expires_at ? Date.parse(credential.expires_at) : null;
  if (expiresAt && expiresAt - Date.now() < 60_000 && credential.refresh_ciphertext) {
    const refreshed = await refreshOauthCredential(env, providerRow, credential);
    if (refreshed) return { accessToken: refreshed };
  }
  return { accessToken };
}

/** Refreshes an OAuth access token; returns the new token or null when not possible. */
export async function refreshOauthCredential(
  env: Env,
  providerRow: ProviderRow,
  credential: CredentialRow,
): Promise<string | null> {
  if (!credential.refresh_ciphertext) return null;
  const definition = definitionForProvider(providerRow);
  const oauth = oauthCredentials(env, definition);
  if (!oauth) return null;
  const refreshToken = await decryptSecret(credential.refresh_ciphertext, env.ENCRYPTION_KEY);
  const token = await refreshAccessToken(oauth.config, {
    refreshToken,
    clientId: oauth.clientId,
    clientSecret: oauth.clientSecret,
  });
  const expiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null;
  await updateCredential(env.DB, credential.id, {
    ciphertext: await encryptSecret(token.access_token, env.ENCRYPTION_KEY),
    refreshCiphertext: token.refresh_token
      ? await encryptSecret(token.refresh_token, env.ENCRYPTION_KEY)
      : undefined,
    expiresAt,
  });
  return token.access_token;
}

export async function exchangeOauthCode(
  env: Env,
  providerRow: ProviderRow,
  input: { code: string; redirectUri: string; verifier?: string },
) {
  const definition = definitionForProvider(providerRow);
  const oauth = oauthCredentials(env, definition);
  if (!oauth) throw GatewayError.badRequest("OAuth is not configured for this provider");
  return exchangeAuthorizationCode(oauth.config, {
    code: input.code,
    clientId: oauth.clientId,
    clientSecret: oauth.clientSecret,
    redirectUri: input.redirectUri,
    verifier: input.verifier,
  });
}

export async function discoverModels(
  env: Env,
  providerRow: ProviderRow,
  credential: ProviderCredential,
): Promise<{ discovered: string[]; added: number }> {
  const definition = definitionForProvider(providerRow);
  if (!definition.supportsModelDiscovery) {
    throw GatewayError.badRequest("This provider does not support model discovery");
  }
  const { url, init } = buildDiscoveryRequest(definition, providerRow.base_url, credential);
  const response = await fetch(url, init);
  if (!response.ok) {
    throw new GatewayError("provider_error", `Model discovery failed (${response.status})`, {
      providerStatus: response.status,
    });
  }
  const models = parseDiscoveryModels(definition, await response.json());
  const { added } = await bulkUpsertModels(
    env.DB,
    providerRow.id,
    models.map((model) => ({
      modelId: model.id,
      displayName: model.displayName ?? model.id,
      contextTokens: model.contextTokens,
      inputCostPerMTok: model.inputCostPerMTok,
      outputCostPerMTok: model.outputCostPerMTok,
      source: "discovered",
    })),
  );
  return { discovered: models.map((model) => model.id), added };
}

/** Sends a minimal completion request to verify a provider account works. */
export async function testConnectivity(
  env: Env,
  providerRow: ProviderRow,
  candidate: Candidate,
  credential: ProviderCredential,
): Promise<{ ok: boolean; status: number; latencyMs: number; message: string }> {
  const definition = definitionForProvider(providerRow);
  const started = Date.now();
  const { url, init } = buildUpstreamRequest(definition, candidate, credential, {
    model: candidate.upstreamModel,
    messages: [{ role: "user", content: "ping" }],
    stream: false,
    maxTokens: 8,
    passthrough: {},
    requirements: {},
  });
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(Math.min(providerRow.timeout_ms, 30_000)),
    });
    const latencyMs = Date.now() - started;
    if (response.ok) return { ok: true, status: response.status, latencyMs, message: "Provider responded successfully" };
    const text = await response.text();
    return {
      ok: false,
      status: response.status,
      latencyMs,
      message: text.slice(0, 300) || `Provider returned ${response.status}`,
    };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - started,
      message: error instanceof Error ? error.message : "Provider request failed",
    };
  }
}
