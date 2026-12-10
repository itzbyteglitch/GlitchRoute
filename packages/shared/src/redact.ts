const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/(sk_gr_)[A-Za-z0-9_-]{8,}/g, "$1••••"],
  [/(sk-[A-Za-z0-9_-]{6,})/g, "sk-••••"],
  [/(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi, "$1••••"],
  [/((?:api[_-]?key|token|secret|password|authorization)"?\s*[:=]\s*"?)[^"\s,}]{4,}/gi, "$1••••"],
  [/(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g, "••••jwt••••"],
];

export function redact(value: string): string {
  let out = value;
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

export function redactObject<T>(value: T, depth = 0): T {
  if (depth > 6) return value;
  if (typeof value === "string") return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactObject(v, depth + 1)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(authorization|api_?key|password|secret|token|access_token|refresh_token|cookie)$/i.test(k)) {
        out[k] = "••••";
      } else {
        out[k] = redactObject(v, depth + 1);
      }
    }
    return out as unknown as T;
  }
  return value;
}
