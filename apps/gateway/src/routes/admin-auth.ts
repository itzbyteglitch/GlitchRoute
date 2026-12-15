import { asObject, optionalString, requireString } from "@glitchroute/shared";
import { authenticateAdmin, bootstrapAdmin, changePassword, loginAdmin, logoutAdmin, requireAdmin, revokeEverySession } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { ensurePlaygroundKey } from "../services/playground";
import { json, readJson } from "../http";

export async function handleAuthRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  if (path === "/admin/api/auth/status" && ctx.request.method === "GET") {
    const admin = await authenticateAdmin(env, ctx.request);
    const initialized = await env.DB.prepare("SELECT COUNT(*) AS c FROM admin").first<{ c: number }>();
    return json({
      initialized: (initialized?.c ?? 0) > 0,
      authenticated: Boolean(admin),
      email: admin?.email ?? null,
      bootstrapEnabled: Boolean(env.BOOTSTRAP_TOKEN),
      environment: env.ENVIRONMENT ?? "production",
      publicMode: env.GLITCHROUTE_PUBLIC_MODE === "1",
    });
  }

  if (path === "/admin/api/auth/bootstrap" && ctx.request.method === "POST") {
    const body = asObject(await readJson(ctx.request));
    const result = await bootstrapAdmin(env, {
      email: requireString(body.email, "email", { max: 200 }),
      password: requireString(body.password, "password", { min: 12, max: 200 }),
      bootstrapToken: requireString(body.bootstrapToken, "bootstrapToken", { max: 400 }),
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    // The playground is usable the moment the first administrator exists. Provisioning is
    // idempotent and safe to repeat, so a failed attempt here can never leave two keys behind.
    await ensurePlaygroundKey(env).catch(() => undefined);
    return json({ ok: true, email: result.email, csrfToken: result.csrfToken }, 201, {}, result.cookies);
  }

  if (path === "/admin/api/auth/login" && ctx.request.method === "POST") {
    const body = asObject(await readJson(ctx.request));
    const result = await loginAdmin(env, {
      email: requireString(body.email, "email", { max: 200 }),
      password: requireString(body.password, "password", { max: 200 }),
      ip: ctx.ip,
      userAgent: ctx.userAgent,
    });
    // Installations created before the playground existed get their key on the next sign-in.
    await ensurePlaygroundKey(env).catch(() => undefined);
    return json({ ok: true, email: result.email, csrfToken: result.csrfToken }, 200, {}, result.cookies);
  }

  if (path === "/admin/api/auth/logout" && ctx.request.method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const cookies = await logoutAdmin(env, admin, ctx.ip);
    return json({ ok: true }, 200, {}, cookies);
  }

  if (path === "/admin/api/auth/password" && ctx.request.method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    await changePassword(
      env,
      admin,
      {
        currentPassword: requireString(body.currentPassword, "currentPassword", { max: 200 }),
        newPassword: requireString(body.newPassword, "newPassword", { min: 12, max: 200 }),
      },
      ctx.ip,
    );
    return json({ ok: true, message: "Password changed. All sessions were revoked; sign in again." });
  }

  if (path === "/admin/api/auth/sessions/revoke-all" && ctx.request.method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    await revokeEverySession(env, admin, ctx.ip);
    // The caller's own session is included, so the browser is signed out as well.
    const cookies = await logoutAdmin(env, admin, ctx.ip);
    return json({ ok: true, message: "Every administrator session was revoked. Sign in again." }, 200, {}, cookies);
  }

  if (path === "/admin/api/auth/me" && ctx.request.method === "GET") {
    const admin = await requireAdmin(env, ctx.request);
    return json({ email: admin.email, adminId: admin.adminId });
  }

  return null;
}

export function optionalBodyString(body: Record<string, unknown>, field: string) {
  return optionalString(body[field], field);
}
