import {
  CSRF_COOKIE,
  CSRF_HEADER,
  GatewayError,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  constantTimeEqual,
  hashPassword,
  randomToken,
  sha256Hex,
  verifyPassword,
} from "@glitchroute/shared";
import {
  countAdmins,
  createAdmin,
  createSession,
  getAdminByEmail,
  getAdminById,
  getSessionByHash,
  recordAudit,
  revokeAllSessions,
  revokeSession,
  updateAdminPassword,
} from "@glitchroute/storage";
import { acquireSlot } from "../coordination";
import type { Env } from "../env";
import { parseCookies, serializeCookie } from "../http";

export interface AdminContext {
  adminId: string;
  email: string;
  sessionId: string;
  csrfToken: string;
}

const COOKIE_BASE = { httpOnly: true, secure: true, sameSite: "Strict", path: "/" } as const;

export async function isInitialized(env: Env): Promise<boolean> {
  return (await countAdmins(env.DB)) > 0;
}

export async function bootstrapAdmin(
  env: Env,
  input: {
    email: string;
    password: string;
    bootstrapToken: string;
    ip: string | null;
    userAgent: string | null;
  },
) {
  if ((await countAdmins(env.DB)) > 0) {
    throw GatewayError.conflict("GlitchRoute is already initialized");
  }
  const expected = env.BOOTSTRAP_TOKEN;
  if (!expected) {
    throw GatewayError.forbidden(
      "Bootstrap is disabled: set the BOOTSTRAP_TOKEN Worker secret to enable first-run setup",
    );
  }
  if (!constantTimeEqual(expected, input.bootstrapToken)) {
    await recordAudit(env.DB, {
      actor: "anonymous",
      action: "bootstrap.failed",
      ip: input.ip ?? undefined,
    });
    throw GatewayError.forbidden("Invalid bootstrap token");
  }
  const passwordHash = await hashPassword(input.password);
  const adminId = await createAdmin(env.DB, input.email.toLowerCase(), passwordHash);
  await recordAudit(env.DB, {
    actor: "bootstrap",
    action: "admin.created",
    target: input.email,
    ip: input.ip ?? undefined,
  });
  return issueSession(env, adminId, input.email.toLowerCase(), input.ip, input.userAgent);
}

export async function loginAdmin(
  env: Env,
  input: { email: string; password: string; ip: string | null; userAgent: string | null },
) {
  const throttle = await acquireSlot(env, `admin-login:${input.ip ?? "unknown"}`, {
    perMinute: 10,
    perDay: 200,
  });
  if (!throttle.ok) {
    await recordAudit(env.DB, {
      actor: input.email.toLowerCase(),
      action: "admin.login_throttled",
      ip: input.ip ?? undefined,
    });
    throw new GatewayError("rate_limit", "Too many login attempts. Try again shortly.");
  }
  const admin = await getAdminByEmail(env.DB, input.email.toLowerCase());
  const ok = admin ? await verifyPassword(input.password, admin.password_hash) : false;
  if (!admin || !ok) {
    await recordAudit(env.DB, {
      actor: input.email.toLowerCase(),
      action: "admin.login_failed",
      detail: { reason: admin ? "bad_password" : "unknown_email" },
      ip: input.ip ?? undefined,
    });
    throw GatewayError.unauthorized("Invalid email or password");
  }
  await recordAudit(env.DB, {
    actor: admin.email,
    action: "admin.login",
    ip: input.ip ?? undefined,
  });
  return issueSession(env, admin.id, admin.email, input.ip, input.userAgent);
}

export async function issueSession(
  env: Env,
  adminId: string,
  email: string,
  ip: string | null,
  userAgent: string | null,
) {
  const token = randomToken(32);
  const csrfToken = randomToken(24);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const sessionId = await createSession(env.DB, {
    adminId,
    tokenHash,
    csrfToken,
    expiresAt,
    ip: ip ?? undefined,
    userAgent: userAgent ?? undefined,
  });
  const cookies = [
    serializeCookie(SESSION_COOKIE, token, { ...COOKIE_BASE, maxAge: SESSION_TTL_SECONDS }),
    serializeCookie(CSRF_COOKIE, csrfToken, {
      secure: true,
      sameSite: "Strict",
      path: "/",
      maxAge: SESSION_TTL_SECONDS,
    }),
  ];
  return { sessionId, csrfToken, email, cookies };
}

export async function authenticateAdmin(env: Env, request: Request): Promise<AdminContext | null> {
  const cookies = parseCookies(request.headers.get("cookie"));
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const session = await getSessionByHash(env.DB, tokenHash);
  if (!session || session.revoked_at) return null;
  if (Date.parse(session.expires_at) <= Date.now()) return null;
  const admin = await getAdminById(env.DB, session.admin_id);
  if (!admin) return null;
  return {
    adminId: admin.id,
    email: admin.email,
    sessionId: session.id,
    csrfToken: session.csrf_token,
  };
}

export async function requireAdmin(env: Env, request: Request): Promise<AdminContext> {
  const ctx = await authenticateAdmin(env, request);
  if (!ctx) throw GatewayError.unauthorized("Administrator session required");
  if (request.method !== "GET" && request.method !== "HEAD") {
    // Double submit: only the header counts. Accepting the cookie as a fallback would let any
    // cross-site request through, because browsers attach cookies on their own.
    const headerToken = request.headers.get(CSRF_HEADER) ?? "";
    if (!constantTimeEqual(headerToken, ctx.csrfToken)) {
      throw GatewayError.forbidden("CSRF validation failed");
    }
  }
  return ctx;
}

export async function logoutAdmin(env: Env, ctx: AdminContext, ip: string | null = null) {
  await revokeSession(env.DB, ctx.sessionId);
  await recordAudit(env.DB, { actor: ctx.email, action: "admin.logout", ip: ip ?? undefined });
  return [
    serializeCookie(SESSION_COOKIE, "", { ...COOKIE_BASE, maxAge: 0 }),
    serializeCookie(CSRF_COOKIE, "", { secure: true, sameSite: "Strict", path: "/", maxAge: 0 }),
  ];
}

/** Signs every administrator session out at once, including the caller's. */
export async function revokeEverySession(env: Env, ctx: AdminContext, ip: string | null = null) {
  await revokeAllSessions(env.DB, ctx.adminId);
  await recordAudit(env.DB, { actor: ctx.email, action: "admin.sessions_revoked", ip: ip ?? undefined });
}

export async function changePassword(
  env: Env,
  ctx: AdminContext,
  input: { currentPassword: string; newPassword: string },
  ip: string | null = null,
) {
  const admin = await getAdminById(env.DB, ctx.adminId);
  if (!admin) throw GatewayError.unauthorized();
  if (!(await verifyPassword(input.currentPassword, admin.password_hash))) {
    throw GatewayError.forbidden("Current password is incorrect");
  }
  await updateAdminPassword(env.DB, ctx.adminId, await hashPassword(input.newPassword));
  await revokeAllSessions(env.DB, ctx.adminId);
  await recordAudit(env.DB, { actor: ctx.email, action: "admin.password_changed", ip: ip ?? undefined });
}
