import { GatewayError, asObject, optionalNumber } from "@glitchroute/shared";
import {
  allSettings,
  analytics,
  auditRetentionDays,
  exportBundle,
  listAudit,
  listHealth,
  listLogs,
  overview,
  pruneTelemetry,
  recordAudit,
} from "@glitchroute/storage";
import { createSnapshot, deleteSnapshot, listSnapshots, readSnapshot, snapshotsAvailable } from "../backups";
import { purgeCache } from "../cache";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";

export async function handleDataRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/cache" && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    const purged = await purgeCache(env);
    await recordAudit(env.DB, { actor: admin.email, action: "cache.purged", detail: { purged } });
    return json({ ok: true, purged });
  }

  if (path === "/admin/api/overview" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const [summary, health] = await Promise.all([overview(env.DB), listHealth(env.DB)]);
    return json({ ...summary, health });
  }

  if (path === "/admin/api/analytics" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const days = Number(ctx.url.searchParams.get("days") ?? 14);
    return json(await analytics(env.DB, Number.isFinite(days) ? Math.min(Math.max(days, 1), 90) : 14));
  }

  if (path === "/admin/api/logs" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const limit = Number(ctx.url.searchParams.get("limit") ?? 100);
    const status = ctx.url.searchParams.get("status");
    const providerId = ctx.url.searchParams.get("providerId");
    const model = ctx.url.searchParams.get("model");
    const keyId = ctx.url.searchParams.get("keyId");
    const search = ctx.url.searchParams.get("search");
    const logs = await listLogs(env.DB, Number.isFinite(limit) ? limit : 100, {
      status: status ? Number(status) : undefined,
      providerId: providerId ?? undefined,
      model: model ?? undefined,
      keyId: keyId ?? undefined,
      search: search ? search.slice(0, 120) : undefined,
    });
    return json({ logs });
  }

  if (path === "/admin/api/audit" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const limit = Number(ctx.url.searchParams.get("limit") ?? 100);
    return json({ audit: await listAudit(env.DB, Number.isFinite(limit) ? limit : 100) });
  }

  if (path === "/admin/api/health" && method === "GET") {
    await requireAdmin(env, ctx.request);
    return json({ health: await listHealth(env.DB) });
  }

  if (path === "/admin/api/backups" && method === "GET") {
    await requireAdmin(env, ctx.request);
    return json({ available: snapshotsAvailable(env), snapshots: await listSnapshots(env) });
  }

  if (path === "/admin/api/backups" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    if (!snapshotsAvailable(env)) {
      // R2 is an optional binding. Without it the feature degrades to the JSON export rather than
      // failing as an internal error, so no deployment depends on R2 existing.
      return json(
        {
          error: {
            type: "unavailable",
            message: "R2 snapshots are not configured for this deployment; use the JSON export instead",
          },
        },
        501,
      );
    }
    const body = asObject(await readJson(ctx.request).catch(() => ({})));
    const reason = typeof body.reason === "string" && body.reason ? body.reason.slice(0, 60) : "manual";
    const snapshot = await createSnapshot(env, reason);
    await recordAudit(env.DB, { actor: admin.email, action: "backup.snapshot", target: snapshot.key });
    return json(snapshot, 201);
  }

  const snapshotKey = path.startsWith("/admin/api/backups/") ? decodeURIComponent(path.slice(19)) : null;
  if (snapshotKey && method === "GET") {
    await requireAdmin(env, ctx.request);
    const body = await readSnapshot(env, snapshotKey);
    if (!body) throw GatewayError.notFound("Snapshot not found");
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="${snapshotKey.split("/").pop()}"`,
        "cache-control": "no-store",
      },
    });
  }

  if (snapshotKey && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    if (!(await deleteSnapshot(env, snapshotKey))) throw GatewayError.notFound("Snapshot not found");
    await recordAudit(env.DB, { actor: admin.email, action: "backup.deleted", target: snapshotKey });
    return json({ ok: true });
  }

  if (path === "/admin/api/backup/export" && method === "GET") {
    const admin = await requireAdmin(env, ctx.request);
    const bundle = await exportBundle(env.DB);
    await recordAudit(env.DB, { actor: admin.email, action: "backup.exported" });
    return new Response(JSON.stringify(bundle, null, 2), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "content-disposition": `attachment; filename="glitchroute-export-${new Date().toISOString().slice(0, 10)}.json"`,
        "cache-control": "no-store",
      },
    });
  }

  if (path === "/admin/api/maintenance/prune" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const settings = await allSettings(env.DB);
    const body = asObject(await readJson(ctx.request).catch(() => ({})));
    const usageDays =
      optionalNumber(body.usageRetentionDays, "usageRetentionDays", 1, 3650) ??
      Number(settings["retention.usage_days"] ?? 30);
    const logDays =
      optionalNumber(body.logRetentionDays, "logRetentionDays", 1, 3650) ??
      Number(settings["retention.log_days"] ?? 14);
    const auditDays = auditRetentionDays(
      optionalNumber(body.auditRetentionDays, "auditRetentionDays", 1, 3650) ??
        settings["retention.audit_days"],
    );
    await pruneTelemetry(env.DB, usageDays, logDays, auditDays);
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "maintenance.pruned",
      detail: { usageDays, logDays, auditDays },
    });
    return json({ ok: true, usageDays, logDays, auditDays });
  }

  return null;
}

export function unknownAdminRoute(path: string) {
  return GatewayError.notFound(`Unknown admin endpoint: ${path}`);
}
