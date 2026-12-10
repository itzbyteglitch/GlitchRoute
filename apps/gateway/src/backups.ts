import { exportBundle } from "@glitchroute/storage";
import type { Env } from "./env";

/**
 * R2-backed configuration snapshots. D1 stays the system of record; R2 holds dated copies so a
 * bad migration or a deleted provider can be rolled back without a separate host.
 */

export interface SnapshotSummary {
  key: string;
  size: number;
  uploaded: string;
}

const PREFIX = "snapshots/";

export function snapshotsAvailable(env: Env): boolean {
  return Boolean(env.BACKUPS);
}

export async function createSnapshot(env: Env, reason: string): Promise<SnapshotSummary> {
  if (!env.BACKUPS) throw new Error("R2 binding BACKUPS is not configured");
  const bundle = await exportBundle(env.DB);
  const body = JSON.stringify({ createdAt: new Date().toISOString(), reason, bundle }, null, 2);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const key = `${PREFIX}${stamp}-${reason.replace(/[^a-z0-9-]/gi, "")}.json`;
  await env.BACKUPS.put(key, body, {
    httpMetadata: { contentType: "application/json" },
    customMetadata: { reason },
  });
  return { key, size: body.length, uploaded: new Date().toISOString() };
}

export async function listSnapshots(env: Env, limit = 50): Promise<SnapshotSummary[]> {
  if (!env.BACKUPS) return [];
  const page = await env.BACKUPS.list({ prefix: PREFIX, limit });
  return page.objects
    .map((object) => ({
      key: object.key,
      size: object.size,
      uploaded: (object.uploaded ?? new Date()).toISOString(),
    }))
    .sort((a, b) => b.uploaded.localeCompare(a.uploaded));
}

export async function readSnapshot(env: Env, key: string): Promise<string | null> {
  if (!env.BACKUPS || !key.startsWith(PREFIX)) return null;
  const object = await env.BACKUPS.get(key);
  return object ? object.text() : null;
}

export async function deleteSnapshot(env: Env, key: string): Promise<boolean> {
  if (!env.BACKUPS || !key.startsWith(PREFIX)) return false;
  await env.BACKUPS.delete(key);
  return true;
}
