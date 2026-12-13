import {
  GatewayError,
  normalizeStrategy,
  type CanonicalRequest,
  type CanonicalResponse,
  type CanonicalUsage,
  type Protocol,
} from "@glitchroute/shared";
import {
  backoffDelay,
  classifyFailure,
  FailoverWalk,
  cooldownFor,
  compressRequest,
  interpretWorkflow,
  failoverLimits,
  failoverMessage,
  FAILOVER_SETTING_KEYS,
  isDeterministicModelFailure,
  MODEL_BLOCK_MS,
  parseRetryAfter,
  resolveRoute,
  seededRandom,
  tokensSaved,
  type FailoverLimits,
  type RequestKind,
  type ResolvedRoute,
} from "@glitchroute/core";
import {
  estimateTokens,
  toAnthropicResponse,
  toGeminiResponse,
  toOpenAiResponse,
} from "@glitchroute/protocols";
import { buildUpstreamRequest, parseUpstreamResponse, safeFetch, upstreamError } from "@glitchroute/providers";
import {
  bool,
  getAccount,
  getProvider,
  getActiveWorkflowForAlias,
  listRoutingPolicies,
  loadRoutingInput,
  markAccountFailure,
  markAccountUsed,
  recordLog,
  recordUsage,
  touchApiKey,
  clearModelHealth,
  upsertHealth,
  upsertModelHealth,
} from "@glitchroute/storage";
import { getCooldown, nextCounter, setCooldown } from "../coordination";
import type { Env, RequestContext } from "../env";
import type { ClientIdentity } from "../auth/client";
import { assertRouteAllowed } from "../auth/policy";
import { credentialForAccount, definitionForProvider } from "../services/providers";
import { cacheKey, cachePolicy, isCacheable, readCached, writeCached } from "../cache";
import { streamingResponse } from "./streaming";
import { reserveQuota, settleOnStreamEnd } from "./quota";
import { runOnBinding, usesBinding } from "./binding";
import { applyGuardrails, guardrailPolicy } from "../guardrails";
import { budgetPolicy, enforceBudget, todaySpend, checkBudgetAlerts } from "../budget";
import { detectIntent, semanticRoutingEnabled, withSemanticRequirements } from "../semantic";

export interface CompletionInput {
  env: Env;
  ctx: RequestContext;
  canonical: CanonicalRequest;
  clientProtocol: Protocol;
  identity: ClientIdentity;
}

interface AttemptRecord {
  providerId: string;
  accountId: string;
  model?: string;
  status: number;
  error?: string;
}

const DEFAULT_STRATEGY_KEY = "routing.default_strategy";
/** Providers default an unset max_tokens to their ceiling, which turns into a hard 400 on metered accounts. */
const DEFAULT_MAX_TOKENS = 2048;

/** Rate limits clear fast, and providers usually tell us when: never sit out the full backoff. */
export function rateLimitCooldown(response: Response, body = ""): number {
  const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
  if (retryAfter) return Math.min(retryAfter, 60_000);
  // A per-day cap (free tiers do this) does not clear in seconds, so a short cooldown just
  // sends the next requests back into the same wall.
  if (response.status === 429 && /per day|a day|daily/i.test(body)) return 900_000;
  if (response.status === 429) return 10_000;
  // A quota cap (402) is a daily or monthly ceiling, so a short cooldown just burns retries.
  if (response.status === 402) return 300_000;
  return 15_000;
}

/** Faults that belong to the account or the network, not to one model of it. */
export function isAccountLevelFailure(error: GatewayError): boolean {
  return (
    classifyFailure({
      providerStatus: error.providerStatus ?? null,
      message: error.message,
      category: error.category,
    }) === "account"
  );
}

/**
 * Remember a model the account cannot serve so the next request does not pay for the same failure.
 * Only deterministic faults are remembered; transient ones keep using the account-level signals.
 */
async function rememberModelFault(
  env: Env,
  candidate: { providerId: string; accountId: string; upstreamModel: string },
  providerStatus: number | null,
  message: string,
): Promise<void> {
  if (!isDeterministicModelFailure({ providerStatus, message })) return;
  await upsertModelHealth(env.DB, {
    providerId: candidate.providerId,
    accountId: candidate.accountId,
    modelId: candidate.upstreamModel,
    message: message.slice(0, 400),
    blockedUntil: Date.now() + MODEL_BLOCK_MS,
  });
}

export async function planRoute(
  env: Env,
  requestedModel: string,
  kind: RequestKind = "chat",
): Promise<ResolvedRoute> {
  const snapshot = await loadRoutingInput(env.DB);
  const setting = await env.DB.prepare("SELECT value FROM system_settings WHERE key = ?")
    .bind(DEFAULT_STRATEGY_KEY)
    .first<{ value: string }>();
  const policies = await listRoutingPolicies(env.DB);
  const modelStrategies: Record<string, ReturnType<typeof normalizeStrategy>> = {};
  for (const policy of policies) {
    if (policy.scope === "model" && bool(policy.enabled)) {
      modelStrategies[policy.target] = normalizeStrategy(policy.strategy);
    }
  }
  const route = resolveRoute({
    ...snapshot,
    kind,
    requestedModel,
    defaultStrategy: normalizeStrategy(setting?.value ?? "auto"),
    modelStrategies,
  });
  // A saved workflow owns its alias: it filters the same candidate pool the resolver produced and
  // can only narrow it, never invent a route the catalogue does not have.
  const workflow = await getActiveWorkflowForAlias(env.DB, requestedModel);
  if (!workflow) return route;
  const interpreted = interpretWorkflow(workflow.graph, {
    requestedModel,
    candidates: route.candidates,
    streaming: false,
  });
  return {
    kind: "workflow",
    label: workflow.name,
    strategy: interpreted.plan.strategy ?? route.strategy,
    freeOnly: route.freeOnly,
    candidates: interpreted.pool,
    aliasNote: interpreted.ok
      ? `Routed by the "${workflow.name}" workflow`
      : interpreted.error?.message ?? "The workflow produced no route",
  };
}

/** Failover limits live in system_settings so resilience is tunable without a deploy. */
export async function loadFailoverLimits(env: Env): Promise<FailoverLimits> {
  const rows = await env.DB.prepare(
    `SELECT key, value FROM system_settings WHERE key IN (?, ?, ?)`,
  )
    .bind(FAILOVER_SETTING_KEYS.maxAttempts, FAILOVER_SETTING_KEYS.deadlineMs, FAILOVER_SETTING_KEYS.backoffMs)
    .all<{ key: string; value: string }>();
  const settings: Record<string, string> = {};
  for (const row of rows.results ?? []) settings[row.key] = row.value;
  return failoverLimits(settings);
}

export function estimateCost(
  candidate: { inputCostPerMTok: number; outputCostPerMTok: number },
  usage: CanonicalUsage,
): number {
  return (
    (usage.promptTokens / 1_000_000) * candidate.inputCostPerMTok +
    (usage.completionTokens / 1_000_000) * candidate.outputCostPerMTok
  );
}

export function serialize(
  protocol: Protocol,
  response: CanonicalResponse,
  requestedModel: string,
) {
  if (protocol === "anthropic") return toAnthropicResponse(response, requestedModel);
  if (protocol === "gemini") return toGeminiResponse(response);
  return toOpenAiResponse(response, requestedModel);
}

export async function runCompletion(input: CompletionInput): Promise<Response> {
  const { env, ctx, clientProtocol, identity } = input;
  const canonical = input.canonical.maxTokens === undefined
    ? { ...input.canonical, maxTokens: DEFAULT_MAX_TOKENS }
    : input.canonical;
  const started = Date.now();
  const requestedModel = canonical.model || "auto";

  const budget = await budgetPolicy(env);
  await enforceBudget(env, budget);

  const guardrails = await guardrailPolicy(env);
  const guarded = applyGuardrails(canonical, guardrails);
  const findings = guarded.findings;

  const compressed = compressRequest(guarded.request);
  const savedTokens = tokensSaved(compressed);

  const semantic = (await semanticRoutingEnabled(env)) ? await detectIntent(env, compressed.request) : null;
  const requirements = withSemanticRequirements(canonical.requirements, semantic);
  const policy = await cachePolicy(env);
  const cacheable = policy.enabled && isCacheable(compressed.request, ctx.request.headers);
  const key = cacheable ? await cacheKey(compressed.request, identity.key.id) : null;
  if (key) {
    const hit = await readCached(env, key);
    if (hit) return hit;
  }

  const estimatedPromptTokens = estimateTokens(canonical);

  let route = await planRoute(env, requestedModel);
  if (route.candidates.length === 0) {
    throw GatewayError.routing(
      route.aliasNote ??
        "No provider is configured for this request. Add a provider and account in the dashboard.",
    );
  }
  // Authorization runs on the resolved route, before anything is reserved or sent: an alias, a
  // combo step or an `auto` pick cannot widen what the key was granted.
  route = { ...route, candidates: assertRouteAllowed(identity, route) };

  const reservation = await reserveQuota(env, identity, canonical);

  const executeRoute = async (): Promise<Response> => {
    const limits = await loadFailoverLimits(env);
    const counter = await nextCounter(env, `strategy:${route.strategy}:${requestedModel}`);
    const attempts: AttemptRecord[] = [];
    let lastError: GatewayError | null = null;
    // Seeded from the rotation counter so a given request replays the same fallback order.
    const random = seededRandom(counter * 2654435761 + requestedModel.length);
    const walk = new FailoverWalk({
      candidates: route.candidates,
      limits,
      startedAt: started,
      context: {
        strategy: route.strategy,
        requestedModel,
        stream: canonical.stream,
        requirements,
        random,
        counters: { [`${route.strategy}:${requestedModel}`]: counter },
        freeOnly: route.freeOnly === true,
        estimatedPromptTokens,
      },
    });
    const deadlineAt = started + limits.deadlineMs;

    while (true) {
      const candidate = walk.next();
      if (!candidate) {
        lastError ??= GatewayError.routing(walk.reason ?? "no candidate is currently eligible", {
          attempts,
        });
        break;
      }
      const providerRow = await getProvider(env.DB, candidate.providerId);
      const accountRow = await getAccount(env.DB, candidate.accountId);
      if (!providerRow || !accountRow) {
        walk.markSkip(candidate);
        continue;
      }

      const cooldownUntil = await getCooldown(env, candidate.providerId, candidate.accountId);
      if (cooldownUntil > Date.now()) {
        walk.markSkip(candidate);
        continue;
      }

      walk.markAttempt(candidate);
      const attemptStarted = Date.now();
      try {
        const definition = definitionForProvider(providerRow);
        let response: Response;
        if (usesBinding(definition)) {
          response = await runOnBinding(env, candidate, compressed.request);
        } else {
          const credential = await credentialForAccount(env, providerRow, accountRow);
          const upstream = buildUpstreamRequest(definition, candidate, credential, compressed.request);
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort("provider timeout"), providerRow.timeout_ms);
          try {
            response = await safeFetch(upstream.url, { ...upstream.init, signal: controller.signal });
          } finally {
            clearTimeout(timer);
          }
        }

        if (!response.ok) {
          const text = await response.text().catch(() => "");
          const error = upstreamError(
            text.slice(0, 500) || `Provider returned ${response.status}`,
            response.status,
          );
          attempts.push({
            providerId: candidate.providerId,
            accountId: candidate.accountId,
            model: candidate.upstreamModel,
            status: response.status,
            error: error.message,
          });
          lastError = error;
          const scope = classifyFailure({
            providerStatus: response.status,
            message: error.message,
            category: error.category,
          });
          await Promise.all([
            upsertHealth(env.DB, {
              providerId: candidate.providerId,
              accountId: candidate.accountId,
              ok: false,
              latencyMs: Date.now() - attemptStarted,
            }),
            scope === "model" ? rememberModelFault(env, candidate, response.status, error.message) : null,
          ]);
          walk.recordFailure(candidate, scope);
          if (scope === "account") {
            const cooldownMs = rateLimitCooldown(response, text);
            await Promise.all([
              markAccountFailure(env.DB, candidate.accountId, Date.now() + cooldownMs),
              setCooldown(env, candidate.providerId, candidate.accountId, cooldownMs),
            ]);
            // A rate-limited account needs a moment before the next candidate is worth calling.
            const wait = Math.min(
              backoffDelay(walk.attemptCount, parseRetryAfter(response.headers.get("retry-after"))),
              limits.backoffMs,
              Math.max(0, deadlineAt - Date.now()),
            );
            if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
          }
          continue;
        }

        if (canonical.stream) {
          const stream = streamingResponse({
            env,
            ctx,
            upstream: response,
            candidate,
            protocol: clientProtocol,
            upstreamProtocol: candidate.protocol,
            requestedModel,
            identity,
            started,
            attempts: attempts.length + 1,
            cost: (usage) => estimateCost(candidate, usage),
            onUsage: (usage) => reservation.settle(usage, "completed"),
          });
          // A client that disconnects mid-stream never reaches the encoder's flush, so the release
          // hangs off the body itself.
          return settleOnStreamEnd(stream, () => reservation.settle(null, "abandoned"));
        }

        const json = await response.json();
        const parsed = parseUpstreamResponse(candidate, json, requestedModel);
        const latency = Date.now() - started;
        await markAccountUsed(env.DB, candidate.accountId, Date.now() - attemptStarted);
        await Promise.all([
          upsertHealth(env.DB, {
            providerId: candidate.providerId,
            accountId: candidate.accountId,
            ok: true,
            latencyMs: Date.now() - attemptStarted,
          }),
          clearModelHealth(env.DB, {
            providerId: candidate.providerId,
            accountId: candidate.accountId,
            modelId: candidate.upstreamModel,
          }),
        ]);
        ctx.waitUntil(
          Promise.all([
            recordUsage(env.DB, {
              requestId: ctx.requestId,
              keyId: identity.key.id,
              providerId: candidate.providerId,
              accountId: candidate.accountId,
              model: requestedModel,
              resolvedModel: candidate.upstreamModel,
              status: 200,
              latencyMs: latency,
              promptTokens: parsed.usage.promptTokens,
              completionTokens: parsed.usage.completionTokens,
              costUsd: estimateCost(candidate, parsed.usage),
              errorCategory: null,
            }),
            recordLog(env.DB, {
              requestId: ctx.requestId,
              keyId: identity.key.id,
              model: requestedModel,
              resolvedModel: candidate.upstreamModel,
              providerId: candidate.providerId,
              accountId: candidate.accountId,
              protocol: clientProtocol,
              stream: false,
              status: 200,
              latencyMs: latency,
              attempts: attempts.length + 1,
              fallbackFrom: attempts[0]?.providerId ?? null,
              errorCategory: null,
              message: route.aliasNote ?? null,
            }),
            touchApiKey(env.DB, identity.key.id),
          ]).then(() => undefined),
        );
        if (budget.dailyUsd > 0) {
          ctx.waitUntil(
            todaySpend(env)
              .then((spent) => checkBudgetAlerts(env, budget, spent))
              .catch(() => undefined),
          );
        }
        const payload = new Response(JSON.stringify(serialize(clientProtocol, parsed, requestedModel)), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-request-id": ctx.requestId,
            "x-glitchroute-provider": candidate.providerId,
            "x-glitchroute-model": candidate.upstreamModel,
            "x-glitchroute-strategy": route.strategy,
            "x-glitchroute-compressed-tokens": String(savedTokens),
            ...(semantic ? { "x-glitchroute-intent": semantic.intent } : {}),
            ...(findings.length > 0
              ? { "x-glitchroute-guardrails": findings.map((f) => `${f.kind}:${f.count}`).join(",") }
              : {}),
            "access-control-allow-origin": "*",
          },
        });
        if (key) {
          const ttl = policy.ttlSeconds;
          ctx.waitUntil(writeCached(env, key, payload, ttl).catch(() => undefined));
        }
        await reservation.settle(parsed.usage, "completed");
        return payload;
      } catch (error) {
        const gatewayError =
          error instanceof GatewayError
            ? error
            : new GatewayError("provider_error", errorMessage(error));
        attempts.push({
          providerId: candidate.providerId,
          accountId: candidate.accountId,
          model: candidate.upstreamModel,
          status: gatewayError.status,
          error: gatewayError.message,
        });
        lastError = gatewayError;
        // A model the account cannot serve (missing licence, unknown id) says nothing about the
        // account, so cool only account-wide faults and drop just that model otherwise.
        const scope = classifyFailure({
          providerStatus: gatewayError.providerStatus ?? null,
          message: gatewayError.message,
          category: gatewayError.category,
        });
        walk.recordFailure(candidate, scope);
        if (scope === "account") {
          const cooldownMs = cooldownFor((accountRow.backoff_level ?? 0) + 1);
          await Promise.all([
            markAccountFailure(env.DB, candidate.accountId, Date.now() + cooldownMs),
            setCooldown(env, candidate.providerId, candidate.accountId, cooldownMs),
          ]);
        } else if (scope === "model") {
          await rememberModelFault(env, candidate, gatewayError.providerStatus ?? null, gatewayError.message);
        }
      }
    }

    // A request-level rejection is the same everywhere: return it instead of pretending it was failover.
    const exhausted =
      walk.stop === "deadline" ? "deadline" : walk.stop === "request" ? undefined : "budget";
    const finalError =
      lastError && attempts.length > 0
        ? new GatewayError(
            lastError.category,
            walk.stop === "request"
              ? lastError.message
              : failoverMessage({
                  requestedModel,
                  budget: walk.attemptLimit,
                  eligible: route.candidates.length,
                  tried: attempts.map((a) => ({
                    providerId: a.providerId,
                    providerName: route.candidates.find((c) => c.providerId === a.providerId)?.providerName,
                    model: a.model,
                    message: a.error,
                  })),
                  stopReason: exhausted,
                  lastMessage: lastError.message,
                }),
            { providerStatus: lastError.providerStatus, retryable: lastError.retryable },
          )
        : (lastError ?? GatewayError.routing("No eligible provider account could serve this request"));
    ctx.waitUntil(
      Promise.all([
        recordUsage(env.DB, {
          requestId: ctx.requestId,
          keyId: identity.key.id,
          providerId: attempts[0]?.providerId ?? null,
          accountId: attempts[0]?.accountId ?? null,
          model: requestedModel,
          resolvedModel: null,
          status: finalError.status,
          latencyMs: Date.now() - started,
          promptTokens: 0,
          completionTokens: 0,
          costUsd: 0,
          errorCategory: finalError.category,
        }),
        recordLog(env.DB, {
          requestId: ctx.requestId,
          keyId: identity.key.id,
          model: requestedModel,
          resolvedModel: route.candidates[0]?.upstreamModel ?? null,
          providerId: attempts[0]?.providerId ?? null,
          accountId: attempts[0]?.accountId ?? null,
          protocol: clientProtocol,
          stream: canonical.stream,
          status: finalError.status,
          latencyMs: Date.now() - started,
          attempts: attempts.length,
          fallbackFrom: attempts[0]?.providerId ?? null,
          errorCategory: finalError.category,
          message: finalError.message,
        }),
      ]).then(() => undefined),
    );
    // A request that never reached a provider is refunded; one that did keeps the reservation,
    // because the provider may have processed it before failing.
    await reservation.settle(null, attempts.length > 0 ? "abandoned" : "unused");
    throw finalError;
  };

  try {
    return await executeRoute();
  } catch (error) {
    await reservation.settle(null, "abandoned");
    throw error;
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === "AbortError" || error.message.includes("timeout")) {
      return "Provider request timed out";
    }
    return error.message;
  }
  return "Provider request failed";
}
