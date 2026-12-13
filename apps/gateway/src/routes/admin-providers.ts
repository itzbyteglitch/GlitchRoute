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
  listModels,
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
import { reclassifyModels } from "../services/eligibility";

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
    const [providers, accounts, models] = await Promise.all([
      listProviders(env.DB),
      listAccounts(env.DB),
      listModels(env.DB),
    ]);
    const byCatalog = new Map(providers.map((row) => [row.catalog_id, row]));
    return json({
      providers: providerCatalogSummary().map((entry) => {
        const configured = byCatalog.get(entry.id);
        const accountsFor = configured
          ? accounts.filter((a) => a.provider_id === configured.id)
          : [];
        const modelsFor = configured ? models.filter((m) => m.provider_id === configured.id) : [];
        const enabledModels = modelsFor.filter((m) => m.enabled === 1);
        const confirmed = (m: (typeof modelsFor)[number]) =>
          m.free_tier === 1 && ["verified", "provider", "manual"].includes(m.free_confidence ?? "unknown");
        const possiblyFree = (m: (typeof modelsFor)[number]) => m.free_confidence === "inferred";
        const unknown = (m: (typeof modelsFor)[number]) =>
          m.free_confidence === "unknown" || m.free_tier === null;
        const lastModelUpdate = modelsFor
          .map((m) => m.updated_at)
          .filter((value): value is string => Boolean(value))
          .sort()
          .at(-1);
        return {
          ...entry,
          icon: entry.id,
          connected: Boolean(configured),
          providerId: configured?.id ?? null,
          enabled: configured ? configured.enabled === 1 : false,
          accountCount: accountsFor.length,
          healthyAccountCount: accountsFor.filter((a) => a.enabled === 1 && a.healthy === 1).length,
          modelCount: modelsFor.length,
          enabledModelCount: enabledModels.length,
          freeModelCount: enabledModels.filter(confirmed).length,
          verifiedFreeModelCount: enabledModels.filter(
            (m) => m.free_tier === 1 && ["verified", "manual"].includes(m.free_confidence ?? "unknown"),
          ).length,
          providerFreeModelCount: enabledModels.filter(
            (m) => m.free_tier === 1 && m.free_confidence === "provider",
          ).length,
          possiblyFreeModelCount: enabledModels.filter(possiblyFree).length,
          unknownPriceModelCount: enabledModels.filter(unknown).length,
          // Catalogue availability is not account availability: a free model on a provider whose
          // only account is disabled is listed as free but cannot serve a request today.
          freeModelAccessible: enabledModels.filter(confirmed).length > 0
            ? accountsFor.some((a) => a.enabled === 1)
            : false,
          lastCatalogUpdate: lastModelUpdate ?? configured?.updated_at ?? null,
        };
      }),
    });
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
    await assertSafeProviderUrl(baseUrlRaw);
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
    await reclassifyModels(env, providerId);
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
    if (typeof body.baseUrl === "string") await assertSafeProviderUrl(body.baseUrl);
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
      modelMode: readModelMode(body.modelMode),
      modelInclude: readPatternList(body.modelInclude),
      modelExclude: readPatternList(body.modelExclude),
      modelsSelected: readPatternList(body.modelsSelected),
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

const MODEL_MODES = new Set(["all", "free", "selected", "filter"]);

function readModelMode(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !MODEL_MODES.has(value)) {
    throw GatewayError.badRequest('"modelMode" must be one of all, free, selected, filter');
  }
  return value;
}

/** Glob patterns or model ids, capped so one account cannot store an unbounded list. */
function readPatternList(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw GatewayError.badRequest("Expected an array of model patterns");
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 500);
}
