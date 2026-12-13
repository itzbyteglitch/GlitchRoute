import { parseAnthropicMessages, estimateTokens } from "@glitchroute/protocols";
import { assertModelAllowed, type ClientIdentity } from "../auth/client";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import { runCompletion } from "../execution/executor";

export async function handleMessages(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const body = await readJson(ctx.request);
  const canonical = parseAnthropicMessages(body);
  assertModelAllowed(identity, canonical.model);
  return runCompletion({ env, ctx, canonical, clientProtocol: "anthropic", identity });
}

export async function handleCountTokens(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const canonical = parseAnthropicMessages(await readJson(ctx.request));
  assertModelAllowed(identity, canonical.model);
  const inputTokens = estimateTokens(canonical);
  return json({ input_tokens: inputTokens });
}
