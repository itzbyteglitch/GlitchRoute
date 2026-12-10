import { GatewayError } from "@glitchroute/shared";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [".local", ".internal", ".localhost", ".localdomain"];

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isPrivateIpv6(host: string): boolean {
  const normalized = host.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    normalized === "::1" ||
    normalized === "::" ||
    normalized.startsWith("fc") ||
    normalized.startsWith("fd") ||
    normalized.startsWith("fe80")
  );
}

/**
 * Validates an administrator-supplied provider base URL.
 * Blocks loopback, private ranges, link-local/metadata endpoints and internal DNS names.
 */
export function assertSafeProviderUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw GatewayError.badRequest("Provider base URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw GatewayError.badRequest("Provider base URL must use http(s)");
  }
  const host = url.hostname.toLowerCase();
  if (BLOCKED_HOSTNAMES.has(host)) {
    throw GatewayError.badRequest("Provider base URL points to a blocked host");
  }
  if (BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw GatewayError.badRequest("Provider base URL points to an internal hostname");
  }
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) {
    throw GatewayError.badRequest("Provider base URL points to a private network address");
  }
  if (url.username || url.password) {
    throw GatewayError.badRequest("Provider base URL must not embed credentials");
  }
  return url;
}
