import { GatewayError, ROUTING_PROFILES, asObject } from "@glitchroute/shared";
import { parseOpenAiChat, toOpenAiModels } from "@glitchroute/protocols";
import { listAliases, listCombos, listModels, loadRoutingInput, bool } from "@glitchroute/storage";
import { safeFetch } from "@glitchroute/providers";
import { assertModelAllowed, type ClientIdentity } from "../auth/client";
import { assertRouteAllowed } from "../auth/policy";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import { runCompletion } from "../execution/executor";
import { reserveTokens } from "../execution/quota";

export async function handleChatCompletions(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const body = await readJson(ctx.request);
  const canonical = parseOpenAiChat(body);
  assertModelAllowed(identity, canonical.model);
  // Quota reservation and reconciliation live in runCompletion, so every protocol shares them.
  return runCompletion({ env, ctx, canonical, clientProtocol: "openai", identity });
}

export async function handleModels(env: Env): Promise<Response> {
  const cached = await env.CACHE.get("public:models", "json");
  if (cached) return json(cached);
  const [models, aliases, combos] = await Promise.all([
    listModels(env.DB),
    listAliases(env.DB),
    listCombos(env.DB),
  ]);
  const created = Math.floor(Date.now() / 1000);
  const entries = new Map<string, { id: string; created: number; ownedBy: string }>();
  // Routing profiles are always advertised so a client can switch policy without a dashboard trip.
  for (const profile of ROUTING_PROFILES) {
    entries.set(profile.id, { id: profile.id, created, ownedBy: "glitchroute-profile" });
  }
  for (const alias of aliases) {
    entries.set(alias.alias, { id: alias.alias, created, ownedBy: "glitchroute-alias" });
  }
  for (const combo of combos) {
    if (combo.enabled) {
      entries.set(combo.name, { id: combo.name, created, ownedBy: "glitchroute-combo" });
    }
  }
  for (const model of models) {
    if (!bool(model.enabled)) continue;
    if (!entries.has(model.model_id)) {
      entries.set(model.model_id, { id: model.model_id, created, ownedBy: model.provider_id });
    }
  }
  const payload = toOpenAiModels([...entries.values()]);
  await env.CACHE.put("public:models", JSON.stringify(payload), { expirationTtl: 60 });
  return json(payload);
}

export async function handleEmbeddings(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const body = await readJson(ctx.request);
  const obj = asObject(body);
  const input = obj.input;
  const model = typeof obj.model === "string" ? obj.model : "auto";
  assertModelAllowed(identity, model);
  if (typeof input !== "string" && !Array.isArray(input)) {
    throw GatewayError.badRequest('"input" must be a string or array of strings');
  }
  const inputs = Array.isArray(input) ? input.map(String) : [String(input)];
  const promptTokens = Math.ceil(inputs.join("").length / 4);
  const reservation = await reserveTokens(env, identity, { promptTokens });
  try {
    const response = await runEmbeddings(env, ctx, identity, model, inputs);
    await reservation.settle(
      { promptTokens, completionTokens: 0, totalTokens: promptTokens },
      "completed",
    );
    return response;
  } catch (error) {
    await reservation.settle(null, "unused");
    throw error;
  }
}

async function runEmbeddings(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
  model: string,
  inputs: string[],
): Promise<Response> {
  const { selectCandidate } = await import("@glitchroute/core");
  const snapshot = await loadRoutingInput(env.DB);
  const candidates = snapshot.models
    .filter((m) => m.enabled && m.capabilities.embeddings && (model === "auto" || m.modelId === model))
    .flatMap((m) =>
      snapshot.accounts
        .filter((a) => a.providerId === m.providerId && a.enabled && a.healthy)
        .map((a) => ({
          providerId: m.providerId,
          providerName: m.providerId,
          accountId: a.id,
          model,
          upstreamModel: m.modelId,
          protocol: snapshot.providers.find((p) => p.id === m.providerId)?.protocol ?? "openai",
          baseUrl: snapshot.providers.find((p) => p.id === m.providerId)?.baseUrl ?? "",
          priority: a.priority,
          weight: a.weight,
          capabilities: m.capabilities,
          contextTokens: m.contextTokens,
          inputCostPerMTok: m.inputCostPerMTok,
          outputCostPerMTok: m.outputCostPerMTok,
          healthy: a.healthy,
          lastUsedAt: a.lastUsedAt,
        })),
    );
  if (candidates.length === 0) {
    throw GatewayError.routing(
      "No embedding-capable model is configured. Add an embedding model (for example text-embedding-3-small) and an account.",
    );
  }
  // Embeddings never pass through runCompletion, so the key's policy is applied here instead.
  const permitted = assertRouteAllowed(identity, {
    kind: model === "auto" ? "auto" : "model",
    label: model,
    candidates,
  });
  const selection = selectCandidate(permitted, {
    strategy: "auto",
    requestedModel: model,
    stream: false,
    requirements: { embeddings: true },
    random: Math.random,
    counters: {},
    excluded: [],
    estimatedPromptTokens: 0,
  });
  const candidate = selection.candidate;
  if (!candidate) throw GatewayError.routing(selection.reason);
  if (candidate.protocol !== "openai") {
    throw GatewayError.badRequest(
      `Embeddings are only supported for OpenAI-compatible providers in this build; selected provider speaks ${candidate.protocol}.`,
    );
  }
  const providerRow = await env.DB.prepare("SELECT * FROM providers WHERE id = ?")
    .bind(candidate.providerId)
    .first<Record<string, unknown>>();
  const accountRow = await env.DB.prepare("SELECT * FROM provider_accounts WHERE id = ?")
    .bind(candidate.accountId)
    .first<Record<string, unknown>>();
  if (!providerRow || !accountRow) throw GatewayError.routing("Selected embedding account disappeared");
  const { definitionForProvider, credentialForAccount } = await import("../services/providers");
  const { embedOnBinding, usesBinding } = await import("../execution/binding");
  const definition = definitionForProvider(providerRow as never);
  if (usesBinding(definition)) {
    const { vectors, promptTokens } = await embedOnBinding(env, candidate.upstreamModel, inputs);
    return json({ object: "list", model, data: vectors.map((embedding, index) => ({ object: "embedding", index, embedding })), usage: { prompt_tokens: promptTokens, total_tokens: promptTokens } });
  }
  const credential = await credentialForAccount(env, providerRow as never, accountRow as never);
  const response = await safeFetch(`${candidate.baseUrl.replace(/\/+$/, "")}/embeddings`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(credential.apiKey ? { authorization: `Bearer ${credential.apiKey}` } : {}),
    },
    body: JSON.stringify({ model: candidate.upstreamModel, input: inputs }),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new GatewayError("provider_error", text.slice(0, 400) || "Embedding request failed", {
      providerStatus: response.status,
      retryable: response.status >= 500 || response.status === 429,
    });
  }
  const data = JSON.parse(text) as { data?: Array<{ embedding: number[] }>; usage?: { prompt_tokens?: number } };
  const vectors = (data.data ?? []).map((entry) => entry.embedding);
  const promptTokens = data.usage?.prompt_tokens ?? 0;
  const { recordUsage, recordLog, touchApiKey } = await import("@glitchroute/storage");
  ctx.waitUntil(
    Promise.all([
      recordUsage(env.DB, {
        requestId: ctx.requestId,
        keyId: identity.key.id,
        providerId: candidate.providerId,
        accountId: candidate.accountId,
        model: model,
        status: 200,
        latencyMs: 0,
        promptTokens,
        completionTokens: 0,
        costUsd: (promptTokens / 1_000_000) * candidate.inputCostPerMTok,
        errorCategory: null,
      }),
      recordLog(env.DB, {
        requestId: ctx.requestId,
        keyId: identity.key.id,
        model,
        resolvedModel: candidate.upstreamModel,
        providerId: candidate.providerId,
        accountId: candidate.accountId,
        protocol: "openai",
        stream: false,
        status: 200,
        latencyMs: 0,
        attempts: 1,
        fallbackFrom: null,
        errorCategory: null,
        message: "embeddings",
      }),
      touchApiKey(env.DB, identity.key.id),
    ]).then(() => undefined),
  );
  return json({
    object: "list",
    data: vectors.map((embedding, index) => ({ object: "embedding", index, embedding })),
    model,
    usage: { prompt_tokens: promptTokens, total_tokens: promptTokens },
  });
}

export async function handleResponses(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const body = asObject(await readJson(ctx.request));
  if (body.stream === true) {
    throw GatewayError.badRequest(
      "Streaming /v1/responses is not supported in this build. Use /v1/chat/completions with stream=true.",
    );
  }
  const input = body.input;
  const messages = Array.isArray(input)
    ? input.map((item) => {
        const entry = asObject(item, "input item");
        return { role: entry.role === "assistant" ? "assistant" : "user", content: String(entry.content ?? "") };
      })
    : [{ role: "user", content: String(input ?? "") }];
  if (typeof body.instructions === "string" && body.instructions) {
    messages.unshift({ role: "system", content: body.instructions });
  }
  const canonical = parseOpenAiChat({
    model: typeof body.model === "string" ? body.model : "auto",
    messages,
    stream: false,
    ...(typeof body.max_output_tokens === "number" ? { max_tokens: body.max_output_tokens } : {}),
    ...(typeof body.temperature === "number" ? { temperature: body.temperature } : {}),
  });
  assertModelAllowed(identity, canonical.model);
  {
    const response = await runCompletion({
      env,
      ctx,
      canonical,
      clientProtocol: "openai",
      identity,
    });
    const completion = (await response.json()) as {
      id: string;
      created: number;
      model: string;
      choices: Array<{ message: { content: string | null }; finish_reason: string }>;
      usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    };
    const text = completion.choices[0]?.message.content ?? "";
    return json({
      id: `resp_${completion.id}`,
      object: "response",
      created_at: completion.created,
      model: completion.model,
      status: "completed",
      output: [
        {
          type: "message",
          id: `msg_${completion.id}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text, annotations: [] }],
        },
      ],
      output_text: text,
      usage: {
        input_tokens: completion.usage.prompt_tokens,
        output_tokens: completion.usage.completion_tokens,
        total_tokens: completion.usage.total_tokens,
      },
    });
  }
}
