import { GatewayError, asObject } from "@glitchroute/shared";
import { listAccounts, listCombos, listModels, listProviders } from "@glitchroute/storage";
import { parseOpenAiChat } from "@glitchroute/protocols";
import { assertModelAllowed, type ClientIdentity } from "../auth/client";
import { assertRouteAllowed } from "../auth/policy";
import type { Env, RequestContext } from "../env";
import { json } from "../http";
import { planRoute, runCompletion } from "../execution/executor";

/**
 * MCP and A2A bridging. Agents speak MCP (JSON-RPC tools) and A2A (agent cards plus tasks); making
 * the gateway the single egress means an agent never needs a provider key of its own.
 */

export const MCP_PROTOCOL_VERSION = "2025-06-18";

/** Keep this list aligned with what the router actually ships; nothing should advertise a capability it lacks. */
export const BRIDGE_FEATURES = { mcp: true, a2a: true } as const;

const TOOLS = [
  {
    name: "list_models",
    description: "List every model, alias and combo this gateway can route.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "provider_health",
    description: "Report provider accounts, their health and any active cooldown.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "route_preview",
    description: "Explain which candidate would serve a prompt, without spending tokens.",
    inputSchema: {
      type: "object",
      properties: {
        model: { type: "string", description: "Requested model, alias or combo. Defaults to auto." },
        prompt: { type: "string", description: "The user prompt to route." },
      },
      required: ["prompt"],
    },
  },
  {
    name: "chat",
    description: "Route a chat completion through the gateway and return the assistant message.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "The user prompt." },
        model: { type: "string", description: "Requested model, alias or combo. Defaults to auto." },
        max_tokens: { type: "number", description: "Upper bound on the reply length." },
      },
      required: ["prompt"],
    },
  },
];

interface RpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: unknown;
}

function rpcResult(id: string | number | null | undefined, result: unknown) {
  return { jsonrpc: "2.0", id: id ?? null, result };
}

function rpcError(id: string | number | null | undefined, code: number, message: string) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

function toolText(text: string) {
  return { content: [{ type: "text", text }] };
}

async function callTool(env: Env, ctx: RequestContext, identity: ClientIdentity, name: string, args: Record<string, unknown>) {
  if (name === "list_models") {
    const [models, combos] = await Promise.all([listModels(env.DB), listCombos(env.DB)]);
    const names = [
      ...combos.filter((combo) => combo.enabled).map((combo) => combo.name),
      ...models.filter((model) => model.enabled).map((model) => model.model_id),
    ];
    return toolText(JSON.stringify([...new Set(names)].sort(), null, 2));
  }
  if (name === "provider_health") {
    const [providers, accounts] = await Promise.all([listProviders(env.DB), listAccounts(env.DB)]);
    const byId = new Map(providers.map((provider) => [provider.id, provider.name]));
    const rows = accounts.map((account) => ({
      provider: byId.get(account.provider_id) ?? account.provider_id,
      account: account.label,
      enabled: Boolean(account.enabled),
      healthy: Boolean(account.healthy),
      cooldownUntil: account.cooldown_until ? new Date(account.cooldown_until).toISOString() : null,
      latencyMs: account.latency_ms,
    }));
    return toolText(JSON.stringify(rows, null, 2));
  }
  if (name === "route_preview") {
    const model = typeof args.model === "string" && args.model ? args.model : "auto";
    const prompt = typeof args.prompt === "string" ? args.prompt : "";
    if (!prompt) throw GatewayError.badRequest('"prompt" is required');
    assertModelAllowed(identity, model);
    const planned = await planRoute(env, model);
    const route = { ...planned, candidates: assertRouteAllowed(identity, planned) };
    return toolText(
      JSON.stringify(
        {
          requestedModel: model,
          strategy: route.strategy,
          candidates: route.candidates.map((candidate) => ({
            provider: candidate.providerName,
            model: candidate.upstreamModel,
            cost: { input: candidate.inputCostPerMTok, output: candidate.outputCostPerMTok },
            healthy: candidate.healthy,
          })),
          promptLength: prompt.length,
        },
        null,
        2,
      ),
    );
  }
  if (name === "chat") {
    const prompt = typeof args.prompt === "string" ? args.prompt : "";
    if (!prompt) throw GatewayError.badRequest('"prompt" is required');
    const model = typeof args.model === "string" && args.model ? args.model : "auto";
    assertModelAllowed(identity, model);
    const canonical = parseOpenAiChat({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: typeof args.max_tokens === "number" ? args.max_tokens : undefined,
    });
    const response = await runCompletion({ env, ctx, canonical, clientProtocol: "openai", identity });
    const body = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return toolText(body.choices?.[0]?.message?.content ?? "");
  }
  throw GatewayError.badRequest(`Unknown tool: ${name}`);
}

export async function handleMcp(env: Env, ctx: RequestContext, identity: ClientIdentity): Promise<Response> {
  const body = asObject(await ctx.request.json().catch(() => ({})));
  const requests: RpcRequest[] = Array.isArray(body) ? (body as RpcRequest[]) : [body as RpcRequest];
  const replies = await Promise.all(
    requests.map(async (request) => {
      const method = request.method ?? "";
      try {
        if (method === "initialize") {
          return rpcResult(request.id, {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "glitchroute", version: "1.0.0" },
          });
        }
        if (method === "tools/list") return rpcResult(request.id, { tools: TOOLS });
        if (method === "tools/call") {
          const params = asObject(request.params, "params");
          const name = String(params.name ?? "");
          const args = asObject(params.arguments ?? {}, "arguments");
          return rpcResult(request.id, await callTool(env, ctx, identity, name, args));
        }
        if (method === "ping") return rpcResult(request.id, {});
        if (method === "notifications/initialized") return null;
        return rpcError(request.id, -32601, `Method not found: ${method}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Tool call failed";
        return rpcError(request.id, -32603, message);
      }
    }),
  );
  const payload = replies.filter((reply) => reply !== null);
  return json(Array.isArray(body) ? payload : payload[0]);
}

export function agentCard(baseUrl: string) {
  return {
    protocolVersion: "0.3.0",
    name: "GlitchRoute",
    description:
      "OpenAI-compatible AI gateway that routes across providers. Send a message and it picks the model.",
    url: `${baseUrl.replace(/\/+$/, "")}/a2a`,
    preferredTransport: "JSONRPC",
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    skills: [
      {
        id: "route-chat",
        name: "Routed chat",
        description: "Answers a prompt using the best available provider, with automatic failover.",
        tags: ["chat", "routing", "failover"],
      },
      {
        id: "route-preview",
        name: "Routing preview",
        description: "Explains which provider would serve a prompt without spending tokens.",
        tags: ["routing", "diagnostics"],
      },
    ],
  };
}

/** Minimal A2A `message/send` handler: one text part in, one text part out. */
export async function handleA2a(env: Env, ctx: RequestContext, identity: ClientIdentity): Promise<Response> {
  const body = asObject(await ctx.request.json().catch(() => ({})));
  const params = asObject(body.params ?? {}, "params");
  const message = asObject(params.message ?? {}, "message");
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const text = parts
    .map((part) => asObject(part, "part"))
    .filter((part) => part.kind === "text" || typeof part.text === "string")
    .map((part) => String(part.text ?? ""))
    .join("\n")
    .trim();
  if (!text) throw GatewayError.badRequest('A2A message must include a text part');
  const taskId = typeof params.id === "string" ? params.id : crypto.randomUUID();
  const canonical = parseOpenAiChat({ model: "auto", messages: [{ role: "user", content: text }] });
  const response = await runCompletion({ env, ctx, canonical, clientProtocol: "openai", identity });
  const completion = (await response.json()) as { choices?: Array<{ message?: { content?: string } }> };
  return json({
    jsonrpc: "2.0",
    id: body.id ?? null,
    result: {
      id: taskId,
      contextId: typeof params.contextId === "string" ? params.contextId : crypto.randomUUID(),
      status: { state: "completed", timestamp: new Date().toISOString() },
      artifacts: [
        {
          artifactId: crypto.randomUUID(),
          name: "reply",
          parts: [{ kind: "text", text: completion.choices?.[0]?.message?.content ?? "" }],
        },
      ],
      kind: "task",
    },
  });
}
