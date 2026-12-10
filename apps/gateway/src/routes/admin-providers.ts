import {
  GatewayError,
  asObject,
  optionalBoolean,
  optionalNumber,
  optionalString,
  requireString,
} from "@glitchroute/shared";
import {
  CUSTOM_PROVIDER_ID,
  assertSafeProviderUrl,
  getProviderDefinition,
  providerCatalogSummary,
} from "@glitchroute/providers";
import {
  accountView,
  createAccount,
  createProvider,
  deleteAccount,
  deleteProvider,
  getAccount,
  getProvider,
  listAccounts,
  listCredentials,
  listProviders,
  providerView,
  recordAudit,
  updateAccount,
  updateProvider,
  upsertModel,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import { clearCooldown } from "../coordination";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";

export function pathId(path: string, prefix: string, suffix = ""): string | null {
  const match = new RegExp(`^${prefix}/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

export async function handleProviderRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/providers/catalog" && method === "GET") {
    await requireAdmin(env, ctx.request);
    return json({ providers: providerCatalogSummary() });
  }

  if (path === "/admin/api/providers" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const [providers, accounts, credentials] = await Promise.all([
      listProviders(env.DB),
      listAccounts(env.DB),
      listCredentials(env.DB),
    ]);
    return json({
      providers: providers.map((row) => ({
        ...providerView(row),
        accounts: accounts.filter((a) => a.provider_id === row.id).map(accountView),
        credentialCount: credentials.filter((c) => c.provider_id === row.id).length,
      })),
    });
  }

  if (path === "/admin/api/providers" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const catalogId = requireString(body.catalogId, "catalogId", { max: 80 });
    const catalog = getProviderDefinition(catalogId);
    const baseUrlRaw = optionalString(body.baseUrl, "baseUrl") ?? catalog?.baseUrl ?? "";
    if (!baseUrlRaw) throw GatewayError.badRequest('"baseUrl" is required for custom providers');
    assertSafeProviderUrl(baseUrlRaw);
    const name = optionalString(body.name, "name") ?? catalog?.name ?? "Custom provider";
    const providerId = await createProvider(env.DB, {
      catalogId: catalog?.id ?? CUSTOM_PROVIDER_ID,
      name,
      baseUrl: baseUrlRaw.replace(/\/+$/, ""),
      protocol:
        (optionalString(body.protocol, "protocol") as "openai" | "anthropic" | "gemini" | undefined) ??
        catalog?.protocol ??
        "openai",
      authKind:
        (optionalString(body.authKind, "authKind") as "api_key" | "oauth" | "none" | undefined) ??
        catalog?.authKind ??
        "api_key",
      priority: optionalNumber(body.priority, "priority", 0, 10_000) ?? 100,
      timeoutMs: optionalNumber(body.timeoutMs, "timeoutMs", 1000, 300_000) ?? 120_000,
      supportsModelDiscovery: catalog?.supportsModelDiscovery ?? false,
      oauthConfig: catalog?.oauth ? { catalog: catalog.id } : undefined,
    });
    for (const model of catalog?.seedModels ?? []) {
      await upsertModel(env.DB, {
        providerId,
        modelId: model.id,
        displayName: model.displayName,
        contextTokens: model.contextTokens,
        inputCostPerMTok: model.inputCostPerMTok,
        outputCostPerMTok: model.outputCostPerMTok,
        capabilities: model.capabilities,
        source: "seed",
      });
    }
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.created",
      target: name,
      detail: { catalogId, baseUrl: baseUrlRaw },
      ip: ctx.ip ?? undefined,
    });
    return json({ ok: true, id: providerId }, 201);
  }

  const providerId = pathId(path, "/admin/api/providers");
  if (providerId && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    if (typeof body.baseUrl === "string") assertSafeProviderUrl(body.baseUrl);
    const ok = await updateProvider(env.DB, providerId, {
      name: optionalString(body.name, "name"),
      baseUrl: optionalString(body.baseUrl, "baseUrl")?.replace(/\/+$/, ""),
      enabled: optionalBoolean(body.enabled, "enabled"),
      priority: optionalNumber(body.priority, "priority", 0, 10_000),
      timeoutMs: optionalNumber(body.timeoutMs, "timeoutMs", 1000, 300_000),
    });
    if (!ok) throw GatewayError.notFound("Provider not found");
    await recordAudit(env.DB, { actor: admin.email, action: "provider.updated", target: providerId });
    return json({ ok: true });
  }

  if (providerId && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteProvider(env.DB, providerId);
    await recordAudit(env.DB, { actor: admin.email, action: "provider.deleted", target: providerId });
    return json({ ok: true });
  }

  const accountsProviderId = pathId(path, "/admin/api/providers", "/accounts");
  if (accountsProviderId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const providerRow = await getProvider(env.DB, accountsProviderId);
    if (!providerRow) throw GatewayError.notFound("Provider not found");
    const body = asObject(await readJson(ctx.request));
    const label = requireString(body.label, "label", { max: 120 });
    const accountId = await createAccount(env.DB, {
      providerId: providerRow.id,
      label,
      authKind: providerRow.auth_kind === "oauth" ? "oauth" : "api_key",
      priority: optionalNumber(body.priority, "priority", 0, 10_000) ?? 100,
      weight: optionalNumber(body.weight, "weight", 1, 1000) ?? 1,
      planLabel: optionalString(body.planLabel, "planLabel"),
      quotaTotal: optionalNumber(body.quotaTotal, "quotaTotal", 0) ?? null,
      quotaUsed: optionalNumber(body.quotaUsed, "quotaUsed", 0) ?? null,
      quotaResetAt: optionalString(body.quotaResetAt, "quotaResetAt"),
    });
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "provider.account_created",
      target: `${providerRow.name}/${label}`,
    });
    return json({ ok: true, id: accountId }, 201);
  }

  const accountId = pathId(path, "/admin/api/accounts");
  if (accountId && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const ok = await updateAccount(env.DB, accountId, {
      label: optionalString(body.label, "label"),
      enabled: optionalBoolean(body.enabled, "enabled"),
      priority: optionalNumber(body.priority, "priority", 0, 10_000),
      weight: optionalNumber(body.weight, "weight", 1, 1000),
      planLabel: optionalString(body.planLabel, "planLabel") ?? null,
      quotaTotal: optionalNumber(body.quotaTotal, "quotaTotal", 0) ?? null,
      quotaUsed: optionalNumber(body.quotaUsed, "quotaUsed", 0) ?? null,
      quotaResetAt: optionalString(body.quotaResetAt, "quotaResetAt") ?? null,
      healthy: optionalBoolean(body.healthy, "healthy"),
    });
    if (!ok) throw GatewayError.notFound("Account not found");
    if (optionalBoolean(body.healthy, "healthy") === true) {
      const account = await getAccount(env.DB, accountId);
      if (account) await clearCooldown(env, account.provider_id, accountId);
    }
    await recordAudit(env.DB, { actor: admin.email, action: "provider.account_updated", target: accountId });
    return json({ ok: true });
  }

  if (accountId && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    await deleteAccount(env.DB, accountId);
    await recordAudit(env.DB, { actor: admin.email, action: "provider.account_deleted", target: accountId });
    return json({ ok: true });
  }

  return null;
}
