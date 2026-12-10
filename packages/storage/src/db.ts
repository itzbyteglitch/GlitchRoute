export const now = () => new Date().toISOString();
export const uuid = () => crypto.randomUUID();

export async function first<T>(stmt: D1PreparedStatement | null): Promise<T | null> {
  if (!stmt) return null;
  return (await stmt.first<T>()) ?? null;
}

export async function all<T>(stmt: D1PreparedStatement): Promise<T[]> {
  const result = await stmt.all<T>();
  return result.results ?? [];
}

export function bool(value: unknown): boolean {
  return value === 1 || value === true || value === "1";
}

export function num(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function jsonParse<T>(value: unknown, fallback: T): T {
  if (typeof value !== "string" || !value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export interface AdminRow {
  id: string;
  email: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
}

export async function countAdmins(db: D1Database): Promise<number> {
  const row = await first<{ c: number }>(db.prepare("SELECT COUNT(*) AS c FROM admin"));
  return row?.c ?? 0;
}

export async function getAdminByEmail(db: D1Database, email: string) {
  return first<AdminRow>(db.prepare("SELECT * FROM admin WHERE email = ?").bind(email));
}

export async function getAdminById(db: D1Database, id: string) {
  return first<AdminRow>(db.prepare("SELECT * FROM admin WHERE id = ?").bind(id));
}

export async function createAdmin(db: D1Database, email: string, passwordHash: string) {
  const id = uuid();
  const ts = now();
  await db
    .prepare(
      "INSERT INTO admin (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id, email, passwordHash, ts, ts)
    .run();
  return id;
}

export async function updateAdminPassword(db: D1Database, id: string, passwordHash: string) {
  await db
    .prepare("UPDATE admin SET password_hash = ?, updated_at = ? WHERE id = ?")
    .bind(passwordHash, now(), id)
    .run();
}

export interface SessionRow {
  id: string;
  admin_id: string;
  token_hash: string;
  csrf_token: string;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  ip: string | null;
  user_agent: string | null;
}

export async function createSession(
  db: D1Database,
  input: { adminId: string; tokenHash: string; csrfToken: string; expiresAt: string; ip?: string; userAgent?: string },
) {
  const id = uuid();
  await db
    .prepare(
      `INSERT INTO admin_sessions (id, admin_id, token_hash, csrf_token, created_at, expires_at, ip, user_agent)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      id,
      input.adminId,
      input.tokenHash,
      input.csrfToken,
      now(),
      input.expiresAt,
      input.ip ?? null,
      input.userAgent ?? null,
    )
    .run();
  return id;
}

export async function getSessionByHash(db: D1Database, tokenHash: string) {
  return first<SessionRow>(
    db.prepare("SELECT * FROM admin_sessions WHERE token_hash = ?").bind(tokenHash),
  );
}

export async function revokeSession(db: D1Database, id: string) {
  await db.prepare("UPDATE admin_sessions SET revoked_at = ? WHERE id = ?").bind(now(), id).run();
}

export async function revokeAllSessions(db: D1Database, adminId: string) {
  await db
    .prepare("UPDATE admin_sessions SET revoked_at = ? WHERE admin_id = ? AND revoked_at IS NULL")
    .bind(now(), adminId)
    .run();
}

export async function purgeExpiredSessions(db: D1Database) {
  await db
    .prepare("DELETE FROM admin_sessions WHERE expires_at < ? OR (revoked_at IS NOT NULL AND revoked_at < ?)")
    .bind(now(), new Date(Date.now() - 7 * 864e5).toISOString())
    .run();
}

export async function getSetting(db: D1Database, key: string): Promise<string | null> {
  const row = await first<{ value: string }>(
    db.prepare("SELECT value FROM system_settings WHERE key = ?").bind(key),
  );
  return row?.value ?? null;
}

export async function getSettingJson<T>(db: D1Database, key: string, fallback: T): Promise<T> {
  return jsonParse(await getSetting(db, key), fallback);
}

export async function setSetting(db: D1Database, key: string, value: string) {
  await db
    .prepare(
      `INSERT INTO system_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, value, now())
    .run();
}

export async function allSettings(db: D1Database): Promise<Record<string, string>> {
  const rows = await all<{ key: string; value: string }>(
    db.prepare("SELECT key, value FROM system_settings"),
  );
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function recordAudit(
  db: D1Database,
  input: { actor: string; action: string; target?: string; detail?: unknown; ip?: string },
) {
  await db
    .prepare("INSERT INTO audit_logs (id, ts, actor, action, target, detail, ip) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(
      uuid(),
      now(),
      input.actor,
      input.action,
      input.target ?? null,
      input.detail === undefined ? null : JSON.stringify(input.detail).slice(0, 4000),
      input.ip ?? null,
    )
    .run();
}

export async function listAudit(db: D1Database, limit = 100) {
  return all(
    db.prepare("SELECT * FROM audit_logs ORDER BY ts DESC LIMIT ?").bind(Math.min(limit, 500)),
  );
}
