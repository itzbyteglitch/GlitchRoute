import { GatewayError } from "./errors";

export function asObject(value: unknown, what = "body"): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw GatewayError.badRequest(`Invalid ${what}: expected a JSON object`);
  }
  return value as Record<string, unknown>;
}

export function requireString(value: unknown, field: string, opts: { max?: number; min?: number } = {}) {
  if (typeof value !== "string") throw GatewayError.badRequest(`"${field}" must be a string`);
  const trimmed = value.trim();
  if (opts.min !== undefined && trimmed.length < opts.min) {
    throw GatewayError.badRequest(`"${field}" must be at least ${opts.min} characters`);
  }
  if (opts.max !== undefined && trimmed.length > opts.max) {
    throw GatewayError.badRequest(`"${field}" must be at most ${opts.max} characters`);
  }
  return trimmed;
}

export function optionalString(value: unknown, field: string, max = 4096) {
  if (value === undefined || value === null || value === "") return undefined;
  return requireString(value, field, { max });
}

export function optionalNumber(value: unknown, field: string, min?: number, max?: number) {
  if (value === undefined || value === null) return undefined;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) throw GatewayError.badRequest(`"${field}" must be a number`);
  if (min !== undefined && n < min) throw GatewayError.badRequest(`"${field}" must be >= ${min}`);
  if (max !== undefined && n > max) throw GatewayError.badRequest(`"${field}" must be <= ${max}`);
  return n;
}

export function optionalBoolean(value: unknown, field: string) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") throw GatewayError.badRequest(`"${field}" must be a boolean`);
  return value;
}

export function optionalStringArray(value: unknown, field: string, max = 200) {
  if (value === undefined || value === null) return undefined;
  if (!Array.isArray(value)) throw GatewayError.badRequest(`"${field}" must be an array`);
  if (value.length > max) throw GatewayError.badRequest(`"${field}" has too many entries`);
  return value.map((v) => requireString(v, field));
}

export function requireEnum<T extends string>(value: unknown, field: string, allowed: readonly T[]): T {
  if (typeof value !== "string" || !(allowed as readonly string[]).includes(value)) {
    throw GatewayError.badRequest(`"${field}" must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

export function parseJsonBody(raw: string, maxBytes = 8 * 1024 * 1024): unknown {
  if (raw.length > maxBytes) throw GatewayError.badRequest("Request body too large");
  try {
    return JSON.parse(raw);
  } catch {
    throw GatewayError.badRequest("Malformed JSON body");
  }
}
