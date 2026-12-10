const enc = new TextEncoder();
const dec = new TextDecoder();

export const PBKDF2_ITERATIONS = 100_000;

export function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function fromBase64Url(value: string): Uint8Array {
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Copies into a plain ArrayBuffer so WebCrypto's BufferSource typing accepts it. */
function buf(view: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy.buffer;
}

export function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

export function randomToken(length = 32): string {
  return toBase64Url(randomBytes(length));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  let diff = ab.length ^ bb.length;
  const len = Math.max(ab.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}

export async function hmacSign(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return toBase64Url(new Uint8Array(sig));
}

export async function hmacVerify(secret: string, payload: string, signature: string) {
  const expected = await hmacSign(secret, payload);
  return constantTimeEqual(expected, signature);
}

function importAesKey(keyMaterial: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", buf(keyMaterial), { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** AES-256-GCM envelope: v1.<iv b64url>.<ciphertext b64url>. */
export async function encryptSecret(plaintext: string, masterKeyB64: string): Promise<string> {
  const keyBytes = fromBase64Url(masterKeyB64);
  if (keyBytes.length !== 32) throw new Error("Encryption key must be 32 bytes (base64url)");
  const iv = randomBytes(12);
  const key = await importAesKey(keyBytes);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv) }, key, enc.encode(plaintext));
  return `v1.${toBase64Url(iv)}.${toBase64Url(new Uint8Array(ct))}`;
}

export async function decryptSecret(envelope: string, masterKeyB64: string): Promise<string> {
  const [version, ivPart, ctPart] = envelope.split(".");
  if (version !== "v1" || !ivPart || !ctPart) throw new Error("Unsupported ciphertext envelope");
  const key = await importAesKey(fromBase64Url(masterKeyB64));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: buf(fromBase64Url(ivPart)) },
    key,
    buf(fromBase64Url(ctPart)),
  );
  return dec.decode(pt);
}

/** Masked preview for the dashboard: never returns the real secret. */
export function maskSecret(secret: string): string {
  if (secret.length <= 8) return "••••••••";
  return `${secret.slice(0, 4)}${"•".repeat(12)}${secret.slice(-4)}`;
}

async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

export async function hashPassword(
  password: string,
  iterations = PBKDF2_ITERATIONS,
): Promise<string> {
  const salt = randomBytes(16);
  const derived = await pbkdf2(password, salt, iterations);
  return `pbkdf2$sha256$${iterations}$${toBase64Url(salt)}$${toBase64Url(derived)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, hash, iterationsRaw, saltRaw, digestRaw] = stored.split("$");
  if (scheme !== "pbkdf2" || hash !== "sha256" || !iterationsRaw || !saltRaw || !digestRaw) {
    return false;
  }
  const derived = await pbkdf2(password, fromBase64Url(saltRaw), Number(iterationsRaw));
  return constantTimeEqual(toBase64Url(derived), digestRaw);
}

export interface GeneratedClientKey {
  key: string;
  keyHash: string;
  keyPrefix: string;
  keyId: string;
}

/** Generates an sk_gr_ client key. Only the hash and lookup prefix are persisted. */
export async function generateClientKey(prefix: string): Promise<GeneratedClientKey> {
  const secret = toBase64Url(randomBytes(32));
  const key = `${prefix}${secret}`;
  return {
    key,
    keyHash: await sha256Hex(key),
    keyPrefix: secret.slice(0, 8),
    keyId: toBase64Url(randomBytes(9)),
  };
}
