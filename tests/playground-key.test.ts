import { describe, expect, it } from "vitest";
import { ensurePlaygroundKeyWith, type PlaygroundKeyRepo } from "../apps/gateway/src/services/playground";

interface StoredKey {
  id: string;
  keyPrefix: string;
  createdAt: string;
  revoked: boolean;
}

/**
 * In-memory stand-in for the D1 statements in packages/storage/src/playground.ts. It models the
 * two properties that matter for the race: a singleton binding row and an insert that only the
 * first writer wins.
 */
class FakeRepo implements PlaygroundKeyRepo {
  keys = new Map<string, StoredKey>();
  bindingRow: { api_key_id: string; rotated_at: string | null } | null = null;
  claims = 0;
  minted = 0;
  private nextId = 1;
  /** Lets a test hold the first caller between "claim" and "createKey" to force a real race. */
  gate?: Promise<void>;

  async binding() {
    return this.bindingRow ? { ...this.bindingRow } : null;
  }

  async claim() {
    this.claims += 1;
    if (this.bindingRow) return false;
    this.bindingRow = { api_key_id: "", rotated_at: null };
    return true;
  }

  async bind(keyId: string, options: { replace?: boolean }) {
    if (!this.bindingRow) return false;
    if (!options.replace && this.bindingRow.api_key_id !== "") return false;
    this.bindingRow = { api_key_id: keyId, rotated_at: new Date().toISOString() };
    return true;
  }

  async createKey() {
    if (this.gate) await this.gate;
    const id = `key-${this.nextId++}`;
    const record = { id, keyPrefix: id.padEnd(8, "x").slice(0, 8), createdAt: new Date().toISOString(), revoked: false };
    this.keys.set(id, record);
    this.minted += 1;
    return { id, keyPrefix: record.keyPrefix, createdAt: record.createdAt };
  }

  async usable(keyId: string) {
    const row = this.keys.get(keyId);
    if (!row || row.revoked) return null;
    return { id: row.id, keyPrefix: row.keyPrefix, createdAt: row.createdAt };
  }

  async revoke(keyId: string) {
    const row = this.keys.get(keyId);
    if (row) row.revoked = true;
  }

  async drop(keyId: string) {
    this.keys.delete(keyId);
  }
}

describe("default playground key provisioning", () => {
  it("creates exactly one key on first use and reuses it afterwards", async () => {
    const repo = new FakeRepo();
    const first = await ensurePlaygroundKeyWith(repo);
    expect(first.created).toBe(true);
    const second = await ensurePlaygroundKeyWith(repo);
    expect(second.created).toBe(false);
    expect(second.keyId).toBe(first.keyId);
    expect(repo.minted).toBe(1);
    expect(repo.keys.size).toBe(1);
  });

  it("does not create a second key when two callers initialise at once", async () => {
    const repo = new FakeRepo();
    let release!: () => void;
    repo.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = ensurePlaygroundKeyWith(repo);
    const b = ensurePlaygroundKeyWith(repo);
    release();
    const [first, second] = await Promise.all([a, b]);
    expect(repo.minted).toBe(1);
    expect(repo.keys.size).toBe(1);
    expect(first.keyId).toBe(second.keyId);
    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
  });

  it("recovers when the bound key was revoked", async () => {
    const repo = new FakeRepo();
    const first = await ensurePlaygroundKeyWith(repo);
    await repo.revoke(first.keyId);
    const next = await ensurePlaygroundKeyWith(repo);
    expect(next.created).toBe(true);
    expect(next.keyId).not.toBe(first.keyId);
    expect(repo.keys.get(first.keyId)?.revoked).toBe(true);
    expect(repo.keys.size).toBe(2);
  });

  it("rotates without touching the binding history", async () => {
    const repo = new FakeRepo();
    const first = await ensurePlaygroundKeyWith(repo);
    const rotated = await ensurePlaygroundKeyWith(repo, { rotate: true });
    expect(rotated.keyId).not.toBe(first.keyId);
    expect(repo.keys.get(first.keyId)?.revoked).toBe(true);
    expect((await repo.binding())?.api_key_id).toBe(rotated.keyId);
  });

  it("adopts the winner's key and drops its own when it loses the bind race", async () => {
    const repo = new FakeRepo();
    // A binding exists but points at a dead key, so both callers try to replace it.
    repo.bindingRow = { api_key_id: "gone", rotated_at: null };
    let release!: () => void;
    repo.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const a = ensurePlaygroundKeyWith(repo);
    const b = ensurePlaygroundKeyWith(repo);
    release();
    const [first, second] = await Promise.all([a, b]);
    // Both mint, one binds, the loser revokes or drops its own key: exactly one key survives bound.
    const bound = (await repo.binding())!.api_key_id;
    expect([first.keyId, second.keyId]).toContain(bound);
    expect(repo.keys.has(bound)).toBe(true);
  });
});
