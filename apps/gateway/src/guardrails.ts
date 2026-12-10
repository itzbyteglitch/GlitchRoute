import { GatewayError, type CanonicalRequest } from "@glitchroute/shared";
import { allSettings } from "@glitchroute/storage";
import type { Env } from "./env";

/**
 * Prompt guardrails. A gateway is the only place that sees every prompt, so it is the right place to
 * strip personal data and credentials before they reach a provider, a log or a backup.
 */

export type GuardrailMode = "off" | "redact" | "block";

export interface GuardrailPolicy {
  mode: GuardrailMode;
}

export interface GuardrailFinding {
  kind: string;
  count: number;
}

interface Rule {
  kind: string;
  pattern: RegExp;
  replace: string;
  /** Only block on these: a phone number is personal data, a private key is a live liability. */
  severity: "personal" | "secret";
}

const RULES: Rule[] = [
  { kind: "private_key", pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]{0,4000}?-----END [A-Z ]*PRIVATE KEY-----/g, replace: "[redacted-private-key]", severity: "secret" },
  { kind: "aws_access_key", pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replace: "[redacted-aws-key]", severity: "secret" },
  { kind: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replace: "[redacted-jwt]", severity: "secret" },
  { kind: "api_key", pattern: /\b(?:sk|pk|rk|ghp|gho|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{16,}\b/g, replace: "[redacted-api-key]", severity: "secret" },
  { kind: "email", pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, replace: "[redacted-email]", severity: "personal" },
  { kind: "ssn", pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replace: "[redacted-ssn]", severity: "personal" },
  { kind: "phone", pattern: /(?:\+\d{1,3}[\s-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, replace: "[redacted-phone]", severity: "personal" },
];

/** Card numbers are only redacted when they actually pass the Luhn check. */
function luhn(value: string): boolean {
  const digits = value.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = Number(digits[i]);
    if (double) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    double = !double;
  }
  return sum % 10 === 0;
}

export async function guardrailPolicy(env: Env): Promise<GuardrailPolicy> {
  const settings = await allSettings(env.DB);
  const mode = settings["guardrails.mode"];
  return { mode: mode === "redact" || mode === "block" ? mode : "off" };
}

export function scanText(text: string): GuardrailFinding[] {
  const findings: GuardrailFinding[] = [];
  for (const rule of RULES) {
    const matches = text.match(rule.pattern);
    if (matches?.length) findings.push({ kind: rule.kind, count: matches.length });
  }
  const cards = text.match(/\b(?:\d[ -]?){13,19}\b/g) ?? [];
  const validCards = cards.filter(luhn).length;
  if (validCards > 0) findings.push({ kind: "card_number", count: validCards });
  return findings;
}

export function redactText(text: string): { text: string; findings: GuardrailFinding[] } {
  const findings = scanText(text);
  let out = text;
  for (const rule of RULES) out = out.replace(rule.pattern, rule.replace);
  out = out.replace(/\b(?:\d[ -]?){13,19}\b/g, (match) => (luhn(match) ? "[redacted-card]" : match));
  return { text: out, findings };
}

function secretFindings(findings: GuardrailFinding[]): GuardrailFinding[] {
  const secrets = new Set(RULES.filter((rule) => rule.severity === "secret").map((rule) => rule.kind));
  return findings.filter((finding) => secrets.has(finding.kind));
}

export interface GuardedRequest {
  request: CanonicalRequest;
  findings: GuardrailFinding[];
  redacted: boolean;
}

/**
 * Applies the policy to every text part of the prompt. `block` rejects on live secrets, `redact`
 * rewrites the prompt before it leaves the gateway.
 */
export function applyGuardrails(request: CanonicalRequest, policy: GuardrailPolicy): GuardedRequest {
  if (policy.mode === "off") return { request, findings: [], redacted: false };

  const findings = new Map<string, number>();
  const collect = (found: GuardrailFinding[]) => {
    for (const finding of found) {
      findings.set(finding.kind, (findings.get(finding.kind) ?? 0) + finding.count);
    }
  };
  const messages = request.messages.map((message) => {
    if (typeof message.content === "string") {
      const { text, findings: found } = redactText(message.content);
      collect(found);
      return { ...message, content: text };
    }
    const content = message.content.map((part) => {
      if (part.type !== "text") return part;
      const { text, findings: found } = redactText(part.text);
      collect(found);
      return { ...part, text };
    });
    return { ...message, content };
  });

  const collected = [...findings].map(([kind, count]) => ({ kind, count }));
  if (collected.length === 0) return { request, findings: [], redacted: false };

  if (policy.mode === "block") {
    const secrets = secretFindings(collected);
    if (secrets.length > 0) {
      throw GatewayError.badRequest(
        `Request blocked by guardrails: the prompt contains ${secrets.map((s) => s.kind).join(", ")}. Remove the credential or set guardrails.mode to "redact".`,
      );
    }
    return { request, findings: collected, redacted: false };
  }

  return { request: { ...request, messages }, findings: collected, redacted: true };
}
