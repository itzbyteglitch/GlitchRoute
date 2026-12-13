import { CLIENT_KEY_PREFIX, GatewayError, constantTimeEqual, sha256Hex } from "@glitchroute/shared";
import {
  findApiKeyByPrefix,
  getApiKeyPolicy,
  type ApiKeyPolicy,
  type ApiKeyRow,
} from "@glitchroute/storage";
import { assertIdentifierAllowed } from "./policy";

export interface ClientIdentity {
  key: ApiKeyRow;
  policy: ApiKeyPolicy;
}

/** Extracts a GlitchRoute client key from OpenAI, Anthropic or Gemini style requests. */
export function extractClientKey(request: Request, url: URL): string | null {
  const auth = request.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim();
    if (token.startsWith(CLIENT_KEY_PREFIX)) return token;
  }
  const apiKey = request.headers.get("x-api-key");
  if (apiKey?.startsWith(CLIENT_KEY_PREFIX)) return apiKey.trim();
  const goog = request.headers.get("x-goog-api-key");
  if (goog?.startsWith(CLIENT_KEY_PREFIX)) return goog.trim();
  const query = url.searchParams.get("key");
  if (query?.startsWith(CLIENT_KEY_PREFIX)) return query;
  return null;
}

export async function authenticateClient(
  env: { DB: D1Database },
  key: string,
): Promise<ClientIdentity> {
  if (!key.startsWith(CLIENT_KEY_PREFIX)) throw GatewayError.unauthorized("Invalid API key");
  const secret = key.slice(CLIENT_KEY_PREFIX.length);
  if (secret.length < 32) throw GatewayError.unauthorized("Invalid API key");

  const candidates = await findApiKeyByPrefix(env.DB, secret.slice(0, 8));
  if (candidates.length === 0) throw GatewayError.unauthorized("Invalid API key");
  const hash = await sha256Hex(key);
  const match = candidates.find((candidate) => constantTimeEqual(candidate.key_hash, hash));
  if (!match) throw GatewayError.unauthorized("Invalid API key");
  if (!match.enabled || match.revoked_at) {
    throw GatewayError.forbidden("This API key has been revoked");
  }
  if (match.expires_at && Date.parse(match.expires_at) <= Date.now()) {
    throw GatewayError.forbidden("This API key has expired");
  }
  const policy = await getApiKeyPolicy(env.DB, match.id);
  return { key: match, policy };
}

/**
 * Early rejection of an explicit model name. The authoritative check runs on the resolved route in
 * the executor, because aliases, combos and `auto` only name a model after routing.
 */
export function assertModelAllowed(identity: ClientIdentity, model: string) {
  assertIdentifierAllowed(identity, model);
}
