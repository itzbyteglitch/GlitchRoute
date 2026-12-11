import {
  GatewayError,
  openAiErrorBody,
  anthropicErrorBody,
  toGatewayError,
  type Protocol,
} from "@glitchroute/shared";

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers":
    "authorization, content-type, x-api-key, anthropic-version, anthropic-beta, x-goog-api-key, x-glitchroute-csrf, x-request-id",
  "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
  "access-control-max-age": "86400",
};

export function json(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
  setCookies: string[] = [],
) {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...CORS_HEADERS,
    ...extraHeaders,
  });
  for (const cookie of setCookies) headers.append("set-cookie", cookie);
  return new Response(JSON.stringify(data), { status, headers });
}

export function errorResponse(err: unknown, protocol: Protocol, requestId: string) {
  const gatewayError = toGatewayError(err);
  const body =
    protocol === "anthropic"
      ? anthropicErrorBody(gatewayError, requestId)
      : openAiErrorBody(gatewayError, requestId);
  return json(body, gatewayError.status, { "x-request-id": requestId });
}

export function preflight() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

/** Admin routes are same-origin only: a permissive CORS grant buys nothing there. */
export function stripCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const name of Object.keys(CORS_HEADERS)) headers.delete(name);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export async function readJson(request: Request, maxBytes = 8 * 1024 * 1024): Promise<unknown> {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > maxBytes) throw GatewayError.badRequest("Request body too large");
  const text = await request.text();
  if (text.length > maxBytes) throw GatewayError.badRequest("Request body too large");
  if (!text.trim()) throw GatewayError.badRequest("Request body is empty");
  try {
    return JSON.parse(text);
  } catch {
    throw GatewayError.badRequest("Malformed JSON body");
  }
}

export function clientIp(request: Request): string | null {
  return request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for");
}

export function newRequestId(): string {
  return `req_${crypto.randomUUID().replace(/-/g, "")}`;
}

export function parseCookies(header: string | null): Record<string, string> {
  if (!header) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const [rawKey, ...rest] = part.trim().split("=");
    if (!rawKey) continue;
    out[rawKey] = decodeURIComponent(rest.join("=") ?? "");
  }
  return out;
}

export function serializeCookie(
  name: string,
  value: string,
  options: { maxAge?: number; httpOnly?: boolean; secure?: boolean; sameSite?: string; path?: string } = {},
) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.path ?? "/"}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  parts.push(`SameSite=${options.sameSite ?? "Lax"}`);
  return parts.join("; ");
}
