import { describe, expect, it } from "vitest";
import { assertSafeProviderUrl } from "@glitchroute/providers";
import { redact, redactObject } from "@glitchroute/shared";
import { backoffDelay, cooldownFor, parseRetryAfter, shouldRetry, validateCombo } from "@glitchroute/core";

describe("SSRF protection", () => {
  it("accepts public HTTPS provider URLs", () => {
    expect(assertSafeProviderUrl("https://api.openai.com/v1").hostname).toBe("api.openai.com");
  });

  it.each([
    "http://localhost:8080/v1",
    "http://127.0.0.1/v1",
    "http://10.0.0.5/v1",
    "http://192.168.1.10/v1",
    "http://169.254.169.254/latest/meta-data",
    "http://172.16.4.4/v1",
    "https://metadata.google.internal/",
    "https://service.internal/v1",
  ])("blocks %s", (url) => {
    expect(() => assertSafeProviderUrl(url)).toThrow();
  });

  it("rejects credentials embedded in URLs", () => {
    expect(() => assertSafeProviderUrl("https://user:pass@api.example.com/v1")).toThrow();
  });
});

describe("log redaction", () => {
  it("masks client keys, bearer tokens and JWTs", () => {
    const value = redact(
      "key sk_gr_abcdefghijklmnop Authorization: Bearer abcdefghijklmnop eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
    );
    expect(value).not.toContain("sk_gr_abcdefghijklmnop");
    expect(value).not.toContain("Bearer abcdefghijklmnop");
    expect(value).toContain("••••");
  });

  it("masks secret fields in objects", () => {
    const redacted = redactObject({
      authorization: "Bearer xyz",
      nested: { password: "hunter2" },
      ok: "value",
    });
    expect(redacted.authorization).toBe("••••");
    expect(redacted.nested.password).toBe("••••");
    expect(redacted.ok).toBe("value");
  });
});

describe("retry policy", () => {
  it("retries only transient statuses", () => {
    expect(shouldRetry({ status: 429 }, 1, 3)).toBe(true);
    expect(shouldRetry({ status: 503 }, 1, 3)).toBe(true);
    expect(shouldRetry({ status: 400 }, 1, 3)).toBe(false);
    expect(shouldRetry({ status: 401 }, 1, 3)).toBe(false);
    expect(shouldRetry({ status: 503 }, 3, 3)).toBe(false);
  });

  it("honours explicit retryable flags", () => {
    expect(shouldRetry({ status: 400, retryable: true }, 1, 3)).toBe(true);
  });

  it("computes bounded exponential backoff and cooldowns", () => {
    expect(backoffDelay(1)).toBe(250);
    expect(backoffDelay(4)).toBeLessThanOrEqual(2000);
    expect(backoffDelay(1, 100)).toBe(100);
    expect(cooldownFor(0)).toBe(15_000);
    expect(cooldownFor(9)).toBe(300_000);
  });

  it("parses Retry-After headers", () => {
    expect(parseRetryAfter("2")).toBe(2000);
    expect(parseRetryAfter(null)).toBeUndefined();
  });
});

describe("combo validation", () => {
  it("requires at least one candidate", () => {
    const problems = validateCombo(
      { id: "a", name: "loop", strategy: "priority", enabled: true, candidates: [] },
      [],
    );
    expect(problems).toContain("Combo needs at least one candidate");
  });

  it("rejects self referencing combos", () => {
    const problems = validateCombo(
      {
        id: "a",
        name: "loop",
        strategy: "priority",
        enabled: true,
        candidates: [{ providerId: null, model: "loop", weight: 1, position: 0 }],
      },
      [{ id: "b", name: "loop", strategy: "priority", enabled: true, candidates: [] }],
    );
    expect(problems.join(" ")).toContain("itself");
  });
});
