import { GatewayError, toGatewayError, type Protocol } from "@glitchroute/shared";
import { authenticateClient, extractClientKey } from "./auth/client";
import { clientIp, errorResponse, json, newRequestId, preflight, stripCors } from "./http";
import { handleAdminRoutes } from "./routes/admin";
import { handleChatCompletions, handleEmbeddings, handleModels, handleResponses } from "./routes/openai";
import { handleCountTokens, handleMessages } from "./routes/anthropic";
import { handleGeminiModelRoute, handleGeminiModels, parseGeminiPath } from "./routes/gemini";
import { agentCard, handleA2a, handleMcp } from "./routes/mcp";
import { probeAccounts, probesEnabled } from "./probes";
import { budgetPolicy, checkBudgetAlerts, todaySpend } from "./budget";
import { publicStats } from "./services/stats";
import type { Env, RequestContext } from "./env";
import { Coordinator } from "./coordinator";

export { Coordinator };

function protocolForPath(pathname: string): Protocol {
  if (pathname.startsWith("/v1/messages")) return "anthropic";
  if (pathname.startsWith("/v1beta")) return "gemini";
  return "openai";
}

const PRUNE_CRON = "17 3 * * *";

function securityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  const cookies = response.headers.getSetCookie?.() ?? [];
  if (cookies.length > 0) {
    headers.delete("set-cookie");
    for (const cookie of cookies) headers.append("set-cookie", cookie);
  }
  headers.set("x-content-type-options", "nosniff");
  headers.set("referrer-policy", "strict-origin-when-cross-origin");
  headers.set("x-frame-options", "DENY");
  headers.set("permissions-policy", "geolocation=(), microphone=(), camera=()");
  if (!headers.has("content-security-policy")) {
    headers.set(
      "content-security-policy",
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
  }
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request: Request, env: Env, executionCtx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const requestId = newRequestId();
    if (request.method === "OPTIONS") {
      return url.pathname.startsWith("/admin/") ? new Response(null, { status: 204 }) : preflight();
    }

    const ctx: RequestContext = {
      env,
      request,
      url,
      requestId,
      ip: clientIp(request),
      userAgent: request.headers.get("user-agent"),
      waitUntil: (promise) => executionCtx.waitUntil(promise),
    };

    try {
      if (url.pathname === "/health" || url.pathname === "/api/health") {
        return securityHeaders(
          json({
            status: "ok",
            service: "glitchroute",
            requestId,
            time: new Date().toISOString(),
          }),
        );
      }

      if (url.pathname === "/api/config" && request.method === "GET") {
        const adminCount = await env.DB.prepare("SELECT COUNT(*) AS c FROM admin").first<{ c: number }>();
        return securityHeaders(
          json(
            {
              publicMode: env.GLITCHROUTE_PUBLIC_MODE === "1",
              initialized: (adminCount?.c ?? 0) > 0,
              bootstrapEnabled: Boolean(env.BOOTSTRAP_TOKEN),
              registration: false,
            },
            200,
            { "cache-control": "no-store" },
          ),
        );
      }

      if (url.pathname === "/api/stats" && request.method === "GET") {
        return securityHeaders(json(await publicStats(env), 200, { "cache-control": "public, max-age=60" }));
      }

      if (url.pathname === "/.well-known/agent-card.json" && request.method === "GET") {
        return securityHeaders(json(agentCard(url.origin)));
      }

      if (url.pathname === "/admin/api" || url.pathname === "/admin/api/") {
        return stripCors(securityHeaders(
          json({
            service: "glitchroute-admin-api",
            endpoints: [
              "/admin/api/auth/status",
              "/admin/api/overview",
              "/admin/api/api-keys",
              "/admin/api/providers",
              "/admin/api/models",
              "/admin/api/combos",
              "/admin/api/routing",
              "/admin/api/analytics",
              "/admin/api/logs",
              "/admin/api/settings",
            ],
          }),
        ));
      }

      if (url.pathname.startsWith("/admin/api/")) {
        return stripCors(securityHeaders(await handleAdminRoutes(env, ctx, url.pathname)));
      }

      if (url.pathname === "/v1" || url.pathname === "/v1/") {
        return securityHeaders(
          json({
            service: "GlitchRoute",
            description: "OpenAI-compatible AI gateway with intelligent model routing",
            endpoints: [
              "POST /v1/chat/completions",
              "POST /v1/embeddings",
              "POST /v1/responses",
              "GET /v1/models",
              "POST /v1/messages",
              "POST /v1/messages/count_tokens",
              "POST /v1beta/models/{model}:generateContent",
              "POST /v1beta/models/{model}:streamGenerateContent",
              "GET /v1beta/models",
            ],
          }),
        );
      }

      const isGatewayPath =
        url.pathname.startsWith("/v1/") ||
        url.pathname.startsWith("/v1beta/") ||
        url.pathname === "/mcp" ||
        url.pathname === "/a2a";
      if (isGatewayPath) {
        const key = extractClientKey(request, url);
        if (!key) {
          throw GatewayError.unauthorized(
            "Missing GlitchRoute API key. Send Authorization: Bearer sk_gr_... or x-api-key.",
          );
        }
        const identity = await authenticateClient(env, key);

        if (url.pathname === "/v1/chat/completions" && request.method === "POST") {
          return securityHeaders(await handleChatCompletions(env, ctx, identity));
        }
        if (url.pathname === "/v1/embeddings" && request.method === "POST") {
          return securityHeaders(await handleEmbeddings(env, ctx, identity));
        }
        if (url.pathname === "/v1/responses" && request.method === "POST") {
          return securityHeaders(await handleResponses(env, ctx, identity));
        }
        if (url.pathname === "/mcp" && request.method === "POST") {
          return securityHeaders(await handleMcp(env, ctx, identity));
        }
        if (url.pathname === "/a2a" && request.method === "POST") {
          return securityHeaders(await handleA2a(env, ctx, identity));
        }
        if (url.pathname === "/v1/models" && request.method === "GET") {
          return securityHeaders(await handleModels(env));
        }
        if (url.pathname === "/v1/messages" && request.method === "POST") {
          return securityHeaders(await handleMessages(env, ctx, identity));
        }
        if (url.pathname === "/v1/messages/count_tokens" && request.method === "POST") {
          return securityHeaders(await handleCountTokens(env, ctx, identity));
        }
        if (url.pathname === "/v1beta/models" && request.method === "GET") {
          return securityHeaders(await handleGeminiModels(env));
        }
        const gemini = parseGeminiPath(url.pathname);
        if (gemini && request.method === "POST") {
          return securityHeaders(
            await handleGeminiModelRoute(env, ctx, identity, gemini.model, gemini.method),
          );
        }
        throw GatewayError.notFound(`Unknown gateway endpoint: ${url.pathname}`);
      }

      if (env.ASSETS) {
        const asset = await env.ASSETS.fetch(request);
        // The SPA fallback answers unknown paths with index.html; for hashed chunks that turns a
        // stale tab into a MIME error instead of the 404 the client uses to trigger a reload.
        if (url.pathname.startsWith("/assets/") && asset.headers.get("content-type")?.includes("text/html")) {
          return securityHeaders(new Response("Asset not found", { status: 404, headers: { "content-type": "text/plain" } }));
        }
        return securityHeaders(asset);
      }
      throw GatewayError.notFound("Not found");
    } catch (error) {
      const gatewayError = toGatewayError(error);
      const response = securityHeaders(errorResponse(gatewayError, protocolForPath(url.pathname), requestId));
      return url.pathname.startsWith("/admin/") ? stripCors(response) : response;
    }
  },

  async scheduled(event: ScheduledController, env: Env, executionCtx: ExecutionContext) {
    const { pruneTelemetry, allSettings, clearExpiredCooldowns, pruneModelHealth, auditRetentionDays } =
      await import("@glitchroute/storage");
    if (event.cron === PRUNE_CRON) {
      executionCtx.waitUntil(
        (async () => {
          const settings = await allSettings(env.DB);
          await Promise.all([
            pruneTelemetry(
              env.DB,
              Number(settings["retention.usage_days"] ?? 30),
              Number(settings["retention.log_days"] ?? 14),
              auditRetentionDays(settings["retention.audit_days"]),
            ),
            pruneModelHealth(env.DB),
          ]);
        })(),
      );
      return;
    }
    executionCtx.waitUntil(
      (async () => {
        await clearExpiredCooldowns(env.DB);
        if (await probesEnabled(env)) await probeAccounts(env);
        const policy = await budgetPolicy(env);
        if (policy.dailyUsd > 0) await checkBudgetAlerts(env, policy, await todaySpend(env));
      })(),
    );
  },
};
