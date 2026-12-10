import type { Env } from "./env";
import type { AcquireResult } from "./coordinator";

function stub(env: Env, name: string) {
  return env.COORDINATOR.get(env.COORDINATOR.idFromName(name));
}

async function call<T>(env: Env, name: string, op: string, body: unknown): Promise<T> {
  const response = await stub(env, name).fetch(`https://coordinator/${op}`, {
    method: "POST",
    body: JSON.stringify(body ?? {}),
  });
  return (await response.json()) as T;
}

export function acquireSlot(
  env: Env,
  keyId: string,
  input: {
    perMinute?: number | null;
    perDay?: number | null;
    maxConcurrent?: number | null;
    tokensPerDay?: number | null;
    estimatedTokens?: number;
  },
): Promise<AcquireResult> {
  return call<AcquireResult>(env, `key:${keyId}`, "acquire", input);
}

export async function releaseSlot(env: Env, keyId: string): Promise<void> {
  await call(env, `key:${keyId}`, "release", {});
}

export async function addTokens(env: Env, keyId: string, tokens: number): Promise<void> {
  await call(env, `key:${keyId}`, "tokens", { tokens });
}

export async function nextCounter(env: Env, name: string, delta = 1): Promise<number> {
  const result = await call<{ value: number }>(env, `counter:${name}`, "counter", { name, delta });
  return result.value;
}

export async function setCooldown(env: Env, providerId: string, accountId: string, ms: number) {
  await call(env, `provider:${providerId}:${accountId}`, "cooldown:set", { ms });
}

export async function getCooldown(env: Env, providerId: string, accountId: string): Promise<number> {
  const result = await call<{ until: number }>(
    env,
    `provider:${providerId}:${accountId}`,
    "cooldown:get",
    {},
  );
  return result.until;
}

export async function clearCooldown(env: Env, providerId: string, accountId: string) {
  await call(env, `provider:${providerId}:${accountId}`, "cooldown:clear", {});
}
