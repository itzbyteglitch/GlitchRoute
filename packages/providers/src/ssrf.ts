import { GatewayError } from "@glitchroute/shared";

/**
 * Outbound destination policy for administrator-supplied endpoints (custom providers, playground
 * endpoints). Everything a URL can smuggle into a connection attempt is checked here: the literal
 * address in any notation the WHATWG parser normalises, embedded credentials, unusual schemes, and
 * — where a resolver is available — the addresses the name actually resolves to.
 *
 * Runtime note: Cloudflare Workers cannot resolve DNS before connecting, so production calls
 * `assertSafeProviderUrl` without a resolver. The redirect path is therefore fail-closed: see
 * `safeFetch`.
 */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "kubernetes.default",
  "kubernetes.default.svc",
]);

const BLOCKED_SUFFIXES = [
  ".local",
  ".internal",
  ".localhost",
  ".localdomain",
  ".home.arpa",
  ".lan",
  ".corp",
  ".intranet",
  ".svc",
];

function isBlockedIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b, c] = parts as [number, number, number, number];
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF assignments, TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // deprecated 6to4 relay anycast
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

/** Expands an IPv6 literal (including a trailing dotted quad) to eight 16-bit groups. */
function expandIpv6(rawHost: string): number[] | null {
  let host = rawHost.replace(/^\[|\]$/g, "").toLowerCase();
  if (host.includes(".")) {
    const cut = host.lastIndexOf(":");
    const v4 = host.slice(cut + 1);
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(v4)) return null;
    const [a, b, c, d] = v4.split(".").map(Number) as [number, number, number, number];
    host = `${host.slice(0, cut + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const compressed = host.includes("::");
  const [head = "", tail = ""] = host.split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (compressed && missing < 1) return null;
  const groups = [...headGroups, ...Array<string>(compressed ? missing : 0).fill("0"), ...tailGroups];
  if (groups.length !== 8) return null;
  const numbers = groups.map((group) => (/^[0-9a-f]{1,4}$/.test(group) ? parseInt(group, 16) : Number.NaN));
  return numbers.some((value) => !Number.isInteger(value)) ? null : numbers;
}

function ipv4FromGroups(high: number, low: number): string {
  return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
}

function isBlockedIpv6(rawHost: string): boolean {
  const groups = expandIpv6(rawHost);
  if (!groups) return true; // Unparseable IPv6 is not something to connect to.
  const [first, second] = groups as [number, number, ...number[]];
  const zeroPrefix = groups.slice(0, 5).every((value) => value === 0);
  if (groups.every((value) => value === 0)) return true; // ::
  if (zeroPrefix && groups[5] === 0 && groups[6] === 0 && groups[7] === 1) return true; // ::1
  if (zeroPrefix && (groups[5] === 0xffff || groups[5] === 0)) {
    // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d) reach IPv4 space.
    if (isBlockedIpv4(ipv4FromGroups(groups[6] as number, groups[7] as number))) return true;
  }
  // NAT64 64:ff9b::/96 embeds the IPv4 destination in the last 32 bits.
  if (first === 0x64 && second === 0xff9b) {
    if (isBlockedIpv4(ipv4FromGroups(groups[6] as number, groups[7] as number))) return true;
  }
  if ((first & 0xfe00) === 0xfc00) return true; // unique-local fc00::/7
  if ((first & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0x2001 && second === 0x0db8) return true; // documentation
  return false;
}

/** True for any address or hostname the gateway must never connect to. */
export function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (!host) return true;
  if (BLOCKED_HOSTNAMES.has(host)) return true;
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (host.startsWith("[")) return isBlockedIpv6(host);
  if (isBlockedIpv4(host)) return true;
  if (host.includes(":")) return isBlockedIpv6(host);
  return false;
}

export interface SafeUrlOptions {
  /** Resolves a hostname to addresses. Absent in Workers, present in tests and other runtimes. */
  resolveHost?: (hostname: string) => Promise<string[]>;
}

function checkUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw GatewayError.badRequest("Provider base URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw GatewayError.badRequest("Provider base URL must use http(s)");
  }
  if (url.username || url.password) {
    throw GatewayError.badRequest("Provider base URL must not embed credentials");
  }
  if (isBlockedHost(url.hostname)) {
    throw GatewayError.badRequest("Provider base URL points to a private or internal address");
  }
  return url;
}

/**
 * Validates an administrator-supplied provider base URL. Blocks loopback, private, link-local,
 * reserved and metadata destinations, embedded credentials and non-HTTP schemes. When a resolver is
 * supplied, every address the name resolves to is validated as well.
 */
export async function assertSafeProviderUrl(
  rawUrl: string,
  options: SafeUrlOptions = {},
): Promise<URL> {
  const url = checkUrl(rawUrl);
  const addresses = await options.resolveHost?.(url.hostname).catch(() => [] as string[]);
  for (const address of addresses ?? []) {
    if (isBlockedHost(address)) {
      throw GatewayError.badRequest("Provider base URL resolves to a private or internal address");
    }
  }
  return url;
}

const CREDENTIAL_HEADERS = [
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "cookie",
  "proxy-authorization",
];

export interface SafeFetchOptions extends SafeUrlOptions {
  /** Off by default: a provider that redirects a POST is misconfigured, not something to follow. */
  followRedirects?: boolean;
  maxRedirects?: number;
  /** Injected for tests; defaults to the runtime's global fetch. */
  fetchImpl?: typeof fetch;
}

/**
 * Fetches a user-configurable destination with the SSRF policy applied to every hop.
 *
 * Redirects are refused unless `followRedirects` is set, and then each hop is validated before it
 * is requested and credential headers are dropped when the origin changes. That closes the classic
 * "public URL redirects to 169.254.169.254" path, which no amount of validating the first URL can.
 */
export async function safeFetch(
  input: string,
  init: RequestInit = {},
  options: SafeFetchOptions = {},
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRedirects = options.maxRedirects ?? 0;
  let url = await assertSafeProviderUrl(input, options);
  let headers = new Headers(init.headers);
  let origin = url.origin;

  for (let hop = 0; ; hop += 1) {
    const response = await fetchImpl(url.toString(), { ...init, headers, redirect: "manual" });
    const isRedirect = response.status >= 300 && response.status < 400;
    if (!isRedirect) return response;
    const location = response.headers.get("location");
    if (!options.followRedirects || !location || hop >= maxRedirects) return response;

    const next = new URL(location, url);
    url = await assertSafeProviderUrl(next.toString(), options);
    if (url.origin !== origin) {
      // A different origin must never receive the original endpoint's credentials.
      headers = new Headers(headers);
      for (const name of CREDENTIAL_HEADERS) headers.delete(name);
      origin = url.origin;
    }
  }
}
