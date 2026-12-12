import { CLIENT_KEY_PREFIX, GatewayError, generateClientKey } from "@glitchroute/shared";
import {
  bindPlaygroundKey,
  claimPlaygroundBinding,
  createApiKey,
  deleteApiKey,
  getApiKeyById,
  getApiKeyPolicy,
  getPlaygroundBinding,
  revokeApiKey,
} from "@glitchroute/storage";
import type { ClientIdentity } from "../auth/client";
import type { Env } from "../env";

export const PLAYGROUND_KEY_NAME = "Default Playground Key";
/** A playground key exists to test requests, not to serve a product: cap it like a demo key. */
export const PLAYGROUND_KEY_POLICY = {
  max_requests_per_minute: 60,
  max_requests_per_day: 2000,
  max_concurrent: 2,
} as const;

export interface PlaygroundKeyInfo {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  rotatedAt: string | null;
}

/**
 * The storage the key lifecycle needs. Kept behind an interface so the race between two
 * concurrent bootstraps can be exercised in a test without a database.
 */
export interface PlaygroundKeyRepo {
  binding(): Promise<{ api_key_id: string; rotated_at: string | null } | null>;
  claim(): Promise<boolean>;
  bind(keyId: string, options: { replace?: boolean }): Promise<boolean>;
  createKey(): Promise<{ id: string; keyPrefix: string; createdAt: string }>;
  usable(keyId: string): Promise<{ id: string; keyPrefix: string; createdAt: string } | null>;
  revoke(keyId: string): Promise<void>;
  drop(keyId: string): Promise<void>;
}

export function d1Repo(env: Env): PlaygroundKeyRepo {
  return {
    binding: () => getPlaygroundBinding(env.DB),
    claim: () => claimPlaygroundBinding(env.DB),
    bind: (keyId, options) => bindPlaygroundKey(env.DB, keyId, options),
    createKey: async () => {
      const generated = await generateClientKey(CLIENT_KEY_PREFIX);
      await createApiKey(env.DB, {
        name: PLAYGROUND_KEY_NAME,
        keyId: generated.keyId,
        keyHash: generated.keyHash,
        keyPrefix: generated.keyPrefix,
        expiresAt: null,
        policy: { ...PLAYGROUND_KEY_POLICY },
      });
      return { id: generated.keyId, keyPrefix: generated.keyPrefix, createdAt: new Date().toISOString() };
    },
    usable: async (keyId) => {
      if (!keyId) return null;
      const row = await getApiKeyById(env.DB, keyId);
      if (!row || !row.enabled || row.revoked_at) return null;
      if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) return null;
      return { id: row.id, keyPrefix: row.key_prefix, createdAt: row.created_at };
    },
    revoke: (keyId) => revokeApiKey(env.DB, keyId),
    drop: (keyId) => deleteApiKey(env.DB, keyId),
  };
}

/**
 * Creates the playground key once. Two concurrent callers cannot both create one: the singleton
 * row is claimed with an insert only the first writer wins, and the loser adopts the winner's key
 * instead of minting a second secret.
 */
export async function ensurePlaygroundKeyWith(
  repo: PlaygroundKeyRepo,
  options: { rotate?: boolean } = {},
): Promise<{ keyId: string; created: boolean }> {
  const binding = await repo.binding();
  if (binding && !options.rotate) {
    const existing = await repo.usable(binding.api_key_id);
    if (existing) return { keyId: existing.id, created: false };
  }

  if (!binding) {
    const claimed = await repo.claim();
    if (!claimed) {
      // Another writer owns the row. Adopt their key once it lands.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const current = await repo.binding();
        const usable = current ? await repo.usable(current.api_key_id) : null;
        if (usable) return { keyId: usable.id, created: false };
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      throw GatewayError.conflict("The playground key is being initialised. Try again.");
    }
  }

  const previous = binding?.api_key_id ?? "";
  const minted = await repo.createKey();
  const bound = await repo.bind(minted.id, { replace: Boolean(binding) });
  if (!bound) {
    // Another writer won the singleton. Throw our key away rather than leaving a stray secret.
    await repo.drop(minted.id);
    const current = await repo.binding();
    const usable = current ? await repo.usable(current.api_key_id) : null;
    if (usable) return { keyId: usable.id, created: false };
    throw GatewayError.conflict("The playground key could not be initialised. Try again.");
  }
  if (previous && previous !== minted.id) await repo.revoke(previous);
  return { keyId: minted.id, created: true };
}

export async function ensurePlaygroundKey(env: Env, options: { rotate?: boolean } = {}) {
  return ensurePlaygroundKeyWith(d1Repo(env), options);
}

export async function playgroundKeyInfo(env: Env): Promise<PlaygroundKeyInfo> {
  const { keyId } = await ensurePlaygroundKey(env);
  const binding = await getPlaygroundBinding(env.DB);
  const row = await getApiKeyById(env.DB, keyId);
  if (!row) throw GatewayError.internal("The playground key disappeared");
  return {
    id: row.id,
    name: row.name,
    keyPrefix: row.key_prefix,
    createdAt: row.created_at,
    rotatedAt: binding?.rotated_at ?? null,
  };
}

/** Rotating mints a new secret, repoints the singleton and revokes only the old playground key. */
export async function rotatePlaygroundKey(env: Env): Promise<{ keyId: string }> {
  const binding = await getPlaygroundBinding(env.DB);
  if (!binding) return { keyId: (await ensurePlaygroundKey(env)).keyId };
  return ensurePlaygroundKeyWith(d1Repo(env), { rotate: true });
}

/**
 * The identity used for playground traffic. It is a normal client key: model restrictions, rate
 * limits and usage accounting all apply exactly as they would to any other key.
 */
export async function playgroundIdentity(env: Env): Promise<ClientIdentity> {
  const { keyId } = await ensurePlaygroundKey(env);
  const row = await getApiKeyById(env.DB, keyId);
  if (!row) throw GatewayError.internal("The playground key disappeared");
  const policy = await getApiKeyPolicy(env.DB, row.id);
  return { key: row, policy };
}
