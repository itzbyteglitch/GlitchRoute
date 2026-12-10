import { describe, expect, it } from "vitest";
import { GatewayError, type CanonicalRequest } from "@glitchroute/shared";
import { applyGuardrails, redactText, scanText } from "../apps/gateway/src/guardrails";

function request(content: string): CanonicalRequest {
  return {
    model: "auto",
    messages: [{ role: "user", content }],
    stream: false,
    passthrough: {},
    requirements: {},
  };
}

describe("guardrails", () => {
  it("detects personal data and live secrets", () => {
    const findings = scanText("mail me at ada@example.com, card 4242 4242 4242 4242, key sk-abcdefghijklmnopqrst");
    const kinds = findings.map((finding) => finding.kind);
    expect(kinds).toContain("email");
    expect(kinds).toContain("card_number");
    expect(kinds).toContain("api_key");
  });

  it("ignores digit runs that fail the Luhn check", () => {
    expect(scanText("order 1234 5678 9012 3456").some((finding) => finding.kind === "card_number")).toBe(false);
  });

  it("redacts rather than corrupts surrounding text", () => {
    const { text, findings } = redactText("ping ada@example.com now");
    expect(text).toBe("ping [redacted-email] now");
    expect(findings).toEqual([{ kind: "email", count: 1 }]);
  });

  it("passes prompts through untouched when the policy is off", () => {
    const original = request("key sk-abcdefghijklmnopqrst");
    const guarded = applyGuardrails(original, { mode: "off" });
    expect(guarded.request).toBe(original);
    expect(guarded.findings).toEqual([]);
  });

  it("rewrites the prompt in redact mode", () => {
    const guarded = applyGuardrails(request("reach me at ada@example.com"), { mode: "redact" });
    expect(guarded.redacted).toBe(true);
    expect(guarded.request.messages[0]!.content).toBe("reach me at [redacted-email]");
  });

  it("rejects live secrets in block mode but allows personal data", () => {
    expect(() => applyGuardrails(request("token sk-abcdefghijklmnopqrst"), { mode: "block" })).toThrow(GatewayError);
    const personal = applyGuardrails(request("email ada@example.com"), { mode: "block" });
    expect(personal.request.messages[0]!.content).toContain("ada@example.com");
  });
});
