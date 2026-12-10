import { describe, expect, it } from "vitest";
import {
  constantTimeEqual,
  decryptSecret,
  encryptSecret,
  fromBase64Url,
  generateClientKey,
  hashPassword,
  randomToken,
  toBase64Url,
  verifyPassword,
} from "@glitchroute/shared";

const key = toBase64Url(new Uint8Array(32).fill(7));

describe("crypto", () => {
  it("round-trips base64url encoding", () => {
    const bytes = new Uint8Array([1, 2, 3, 250, 251, 252]);
    expect([...fromBase64Url(toBase64Url(bytes))]).toEqual([...bytes]);
  });

  it("encrypts and decrypts provider credentials with AES-256-GCM", async () => {
    const secret = "sk-provider-secret-value";
    const envelope = await encryptSecret(secret, key);
    expect(envelope.startsWith("v1.")).toBe(true);
    expect(envelope).not.toContain(secret);
    await expect(decryptSecret(envelope, key)).resolves.toBe(secret);
  });

  it("uses a fresh nonce for every encryption", async () => {
    const a = await encryptSecret("same", key);
    const b = await encryptSecret("same", key);
    expect(a).not.toBe(b);
  });

  it("rejects tampered ciphertext", async () => {
    const envelope = await encryptSecret("value", key);
    const [version, iv, ct] = envelope.split(".");
    const tampered = `${version}.${iv}.${(ct ?? "").slice(0, -4)}AAAA`;
    await expect(decryptSecret(tampered, key)).rejects.toBeTruthy();
  });

  it("hashes and verifies passwords", async () => {
    const hash = await hashPassword("correct horse battery staple", 1000);
    expect(hash.startsWith("pbkdf2$sha256$1000$")).toBe(true);
    await expect(verifyPassword("correct horse battery staple", hash)).resolves.toBe(true);
    await expect(verifyPassword("wrong password", hash)).resolves.toBe(false);
  });

  it("generates sk_gr_ keys with a hash and lookup prefix", async () => {
    const generated = await generateClientKey("sk_gr_");
    expect(generated.key.startsWith("sk_gr_")).toBe(true);
    expect(generated.keyHash).toHaveLength(64);
    expect(generated.keyPrefix).toHaveLength(8);
    expect(generated.key).toContain(generated.keyPrefix);
  });

  it("compares strings without early exit", () => {
    expect(constantTimeEqual("abc", "abc")).toBe(true);
    expect(constantTimeEqual("abc", "abd")).toBe(false);
    expect(constantTimeEqual("abc", "ab")).toBe(false);
  });

  it("produces unique random tokens", () => {
    const tokens = new Set(Array.from({ length: 50 }, () => randomToken(16)));
    expect(tokens.size).toBe(50);
  });
});
