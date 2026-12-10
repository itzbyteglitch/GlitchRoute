import { GatewayError, asObject } from "@glitchroute/shared";
import { estimateTokens, parseGeminiGenerateContent } from "@glitchroute/protocols";
import { bool, listModels } from "@glitchroute/storage";
import { assertModelAllowed, type ClientIdentity } from "../auth/client";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import { runCompletion } from "../execution/executor";
import { reserveSlot, releaseOnStreamEnd } from "../execution/guard";

/** Handles /v1beta/models/{model}:{method} requests. */
export async function handleGeminiModelRoute(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
  modelPath: string,
  method: string,
): Promise<Response> {
  const model = decodeURIComponent(modelPath);
  assertModelAllowed(identity, model);

  if (method === "embedContent" || method === "batchEmbedContents") {
    throw GatewayError.badRequest(
      "Gemini embedContent is not supported in this build. Use /v1/embeddings with an OpenAI-compatible embedding model.",
    );
  }
  if (method !== "generateContent" && method !== "streamGenerateContent") {
    throw GatewayError.notFound(`Unsupported Gemini method: ${method}`);
  }

  const canonical = parseGeminiGenerateContent(await readJson(ctx.request), model);
  canonical.stream = method === "streamGenerateContent";
  const lease = await reserveSlot(env, identity, estimateTokens(canonical));
  try {
    const response = await runCompletion({
      env,
      ctx,
      canonical,
      clientProtocol: "gemini",
      identity,
    });
    return canonical.stream ? releaseOnStreamEnd(response, lease.release) : response;
  } catch (error) {
    await lease.release();
    throw error;
  }
}

export async function handleGeminiModels(env: Env): Promise<Response> {
  const models = await listModels(env.DB);
  const seen = new Set<string>();
  const entries: Array<Record<string, unknown>> = [];
  for (const model of models) {
    if (!bool(model.enabled) || seen.has(model.model_id)) continue;
    seen.add(model.model_id);
    const caps = JSON.parse(model.capabilities) as Record<string, boolean>;
    entries.push({
      name: `models/${model.model_id}`,
      displayName: model.display_name,
      description: `Routed by GlitchRoute via ${model.provider_id}`,
      inputTokenLimit: model.context_tokens,
      outputTokenLimit: Math.min(model.context_tokens, 8192),
      supportedGenerationMethods: [
        ...(caps.chat ? ["generateContent", "streamGenerateContent"] : []),
        ...(caps.embeddings ? ["embedContent"] : []),
      ],
    });
  }
  return json({ models: entries });
}

export function parseGeminiPath(pathname: string): { model: string; method: string } | null {
  const match = /^\/v1beta\/models\/(.+):([A-Za-z]+)$/.exec(pathname);
  if (!match) return null;
  return { model: match[1] ?? "", method: match[2] ?? "" };
}

export function geminiBodyGuard(body: unknown) {
  return asObject(body);
}
