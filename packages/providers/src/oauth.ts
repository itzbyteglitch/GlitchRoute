import { GatewayError, randomBytes, sha256Hex, toBase64Url } from "@glitchroute/shared";
import type { OAuthConfig } from "./registry";

export async function pkceVerifier(): Promise<string> {
  return toBase64Url(randomBytes(48));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

export interface AuthorizationUrlInput {
  config: OAuthConfig;
  clientId: string;
  redirectUri: string;
  state: string;
  verifier?: string;
}

export async function buildAuthorizationUrl(input: AuthorizationUrlInput): Promise<string> {
  const url = new URL(input.config.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", input.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", input.config.scopes.join(" "));
  url.searchParams.set("state", input.state);
  for (const [key, value] of Object.entries(input.config.extraAuthParams ?? {})) {
    url.searchParams.set(key, value);
  }
  if (input.config.usePkce) {
    if (!input.verifier) throw new Error("PKCE verifier is required");
    url.searchParams.set("code_challenge", await pkceChallenge(input.verifier));
    url.searchParams.set("code_challenge_method", "S256");
  }
  return url.toString();
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

async function tokenRequest(
  config: OAuthConfig,
  params: Record<string, string>,
): Promise<TokenResponse> {
  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new GatewayError(
      "permission",
      `OAuth token endpoint rejected the request (${response.status})`,
      { details: text.slice(0, 500) },
    );
  }
  return JSON.parse(text) as TokenResponse;
}

export function exchangeAuthorizationCode(
  config: OAuthConfig,
  input: {
    code: string;
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
    verifier?: string;
  },
): Promise<TokenResponse> {
  const params: Record<string, string> = {
    grant_type: "authorization_code",
    code: input.code,
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
  };
  if (input.clientSecret) params.client_secret = input.clientSecret;
  if (input.verifier) params.code_verifier = input.verifier;
  return tokenRequest(config, params);
}

export function refreshAccessToken(
  config: OAuthConfig,
  input: { refreshToken: string; clientId: string; clientSecret?: string },
): Promise<TokenResponse> {
  const params: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: input.refreshToken,
    client_id: input.clientId,
  };
  if (input.clientSecret) params.client_secret = input.clientSecret;
  return tokenRequest(config, params);
}

export async function oauthStateToken(): Promise<string> {
  return toBase64Url(randomBytes(24));
}

export async function oauthStateFingerprint(state: string): Promise<string> {
  return sha256Hex(state);
}
