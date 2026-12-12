import { all, first, jsonParse, now, uuid } from "./db";

export interface PlaygroundKeyBinding {
  id: string;
  api_key_id: string;
  created_at: string;
  rotated_at: string | null;
}

export interface PlaygroundEndpointRow {
  id: string;
  name: string;
  base_url: string;
  protocol: string;
  default_model: string | null;
  headers: string | null;
  credential_ciphertext: string | null;
  created_at: string;
  updated_at: string;
  last_tested_at: string | null;
  last_test_status: string | null;
}

export interface PlaygroundEndpointView {
  id: string;
  name: string;
  baseUrl: string;
  protocol: string;
  defaultModel: string | null;
  headers: Record<string, string>;
  hasCredential: boolean;
  createdAt: string;
  updatedAt: string;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
}

export function toEndpointView(row: PlaygroundEndpointRow): PlaygroundEndpointView {
  return {
    id: row.id,
    name: row.name,
    baseUrl: row.base_url,
    protocol: row.protocol,
    defaultModel: row.default_model,
    headers: jsonParse<Record<string, string>>(row.headers, {}),
    hasCredential: Boolean(row.credential_ciphertext),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
  };
}

export async function getPlaygroundBinding(db: D1Database): Promise<PlaygroundKeyBinding | null> {
  return first<PlaygroundKeyBinding>(
    db.prepare("SELECT * FROM playground_key WHERE id = 'default'"),
  );
}

/**
 * Claims the singleton row. Returns false when another caller already owns it, which is what makes
 * two simultaneous bootstraps safe: only the winner inserts a key.
 */
export async function claimPlaygroundBinding(db: D1Database, timestamp = now()): Promise<boolean> {
  const result = await db
    .prepare(
      "INSERT INTO playground_key (id, api_key_id, created_at, rotated_at) VALUES ('default', '', ?, NULL) ON CONFLICT(id) DO NOTHING",
    )
    .bind(timestamp)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function bindPlaygroundKey(
  db: D1Database,
  apiKeyId: string,
  options: { replace?: boolean; timestamp?: string } = {},
): Promise<boolean> {
  const ts = options.timestamp ?? now();
  // rotated_at records a rotation, not the first provisioning.
  const statement = options.replace
    ? db
        .prepare("UPDATE playground_key SET api_key_id = ?, rotated_at = ? WHERE id = 'default'")
        .bind(apiKeyId, ts)
    : db
        .prepare("UPDATE playground_key SET api_key_id = ? WHERE id = 'default' AND api_key_id = ''")
        .bind(apiKeyId);
  const result = await statement.run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function listPlaygroundEndpoints(db: D1Database): Promise<PlaygroundEndpointView[]> {
  const rows = await all<PlaygroundEndpointRow>(
    db.prepare("SELECT * FROM playground_endpoints ORDER BY name COLLATE NOCASE"),
  );
  return rows.map(toEndpointView);
}

export async function getPlaygroundEndpoint(
  db: D1Database,
  id: string,
): Promise<PlaygroundEndpointRow | null> {
  return first<PlaygroundEndpointRow>(db.prepare("SELECT * FROM playground_endpoints WHERE id = ?").bind(id));
}

export async function createPlaygroundEndpoint(
  db: D1Database,
  input: {
    name: string;
    baseUrl: string;
    protocol: string;
    defaultModel: string | null;
    headers: Record<string, string>;
  },
): Promise<PlaygroundEndpointRow> {
  const ts = now();
  const row: PlaygroundEndpointRow = {
    id: uuid(),
    name: input.name,
    base_url: input.baseUrl,
    protocol: input.protocol,
    default_model: input.defaultModel,
    headers: Object.keys(input.headers).length > 0 ? JSON.stringify(input.headers) : null,
    credential_ciphertext: null,
    created_at: ts,
    updated_at: ts,
    last_tested_at: null,
    last_test_status: null,
  };
  await db
    .prepare(
      `INSERT INTO playground_endpoints
        (id, name, base_url, protocol, default_model, headers, credential_ciphertext, created_at, updated_at, last_tested_at, last_test_status)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, NULL)`,
    )
    .bind(row.id, row.name, row.base_url, row.protocol, row.default_model, row.headers, ts, ts)
    .run();
  return row;
}

export async function updatePlaygroundEndpoint(
  db: D1Database,
  id: string,
  patch: {
    name?: string;
    baseUrl?: string;
    protocol?: string;
    defaultModel?: string | null;
    headers?: Record<string, string>;
  },
) {
  const existing = await getPlaygroundEndpoint(db, id);
  if (!existing) return false;
  await db
    .prepare(
      `UPDATE playground_endpoints
       SET name = ?, base_url = ?, protocol = ?, default_model = ?, headers = ?, updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      patch.name ?? existing.name,
      patch.baseUrl ?? existing.base_url,
      patch.protocol ?? existing.protocol,
      patch.defaultModel === undefined ? existing.default_model : patch.defaultModel,
      patch.headers === undefined
        ? existing.headers
        : Object.keys(patch.headers).length > 0
          ? JSON.stringify(patch.headers)
          : null,
      now(),
      id,
    )
    .run();
  return true;
}

export async function setPlaygroundEndpointCredential(
  db: D1Database,
  id: string,
  ciphertext: string | null,
) {
  await db
    .prepare("UPDATE playground_endpoints SET credential_ciphertext = ?, updated_at = ? WHERE id = ?")
    .bind(ciphertext, now(), id)
    .run();
}

export async function setPlaygroundEndpointTest(db: D1Database, id: string, status: string) {
  const ts = now();
  await db
    .prepare(
      "UPDATE playground_endpoints SET last_tested_at = ?, last_test_status = ?, updated_at = ? WHERE id = ?",
    )
    .bind(ts, status, ts, id)
    .run();
}

export async function deletePlaygroundEndpoint(db: D1Database, id: string) {
  await db.prepare("DELETE FROM playground_endpoints WHERE id = ?").bind(id).run();
}
