import { parseAnthropicMessages, estimateTokens } from "@glitchroute/protocols";
import { assertModelAllowed, type ClientIdentity } from "../auth/client";
import type { Env, RequestContext } from "../env";
import { json, readJson } from "../http";
import { runCompletion } from "../execution/executor";
import { reserveSlot, releaseOnStreamEnd } from "../execution/guard";

export async function handleMessages(
  env: Env,
  ctx: RequestContext,
  identity: ClientIdentity,
): Promise<Response> {
  const body = await readJson(ctx.request);
  const canonical = parseAnthropicMessages(body);
  assertModelAllowed(identity, canonical.model);
  const lease = await reserveSlot(env, identity, estimateTokens(canonical));
  try {
    const response = await runCompletion({
      env,
      ctx,
      canonical,
      clientProtocol: "anthropic",
      identity,
    });
    return canonical.stream ? releaseOnStreamEnd(response, lease.release) : response;
  } catch (error) {
    await lease.release();
    throw error;
  }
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
