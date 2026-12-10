import {
  INTENT_PROTOTYPES,
  matchIntent,
  mergeRequirements,
  type Intent,
  type IntentMatch,
} from "@glitchroute/core";
import type { CanonicalRequest, ModelCapabilities } from "@glitchroute/shared";
import { allSettings } from "@glitchroute/storage";
import type { Env } from "./env";

/**
 * Embedding-backed intent detection for the `auto` strategy. Vectors are cached in KV: the same
 * prompt shape is embedded once, and the prototype set is embedded once per day.
 */

const EMBEDDING_MODEL = "@cf/baai/bge-small-en-v1.5";
const PROMPT_TTL_SECONDS = 3_600;
const PROTOTYPE_TTL_SECONDS = 86_400;

interface AiEmbeddingRunner {
  run(model: string, inputs: Record<string, unknown>): Promise<{ data?: number[][] }>;
}

function embedder(env: Env): AiEmbeddingRunner | null {
  const binding = env.AI as unknown as AiEmbeddingRunner | undefined;
  return binding && typeof binding.run === "function" ? binding : null;
}

async function digest(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function embed(env: Env, texts: string[]): Promise<number[][]> {
  const ai = embedder(env);
  if (!ai) throw new Error("Workers AI binding is not configured");
  const output = await ai.run(EMBEDDING_MODEL, { text: texts });
  return output.data ?? [];
}

async function prototypeVectors(env: Env): Promise<Record<string, number[]> | null> {
  const cached = await env.CACHE.get("semantic:prototypes:v1", "json");
  if (cached) return cached as Record<string, number[]>;
  const flat = INTENT_PROTOTYPES.flatMap((prototype) =>
    prototype.samples.map((sample) => ({ intent: prototype.intent, sample })),
  );
  const vectors = await embed(env, flat.map((entry) => entry.sample));
  if (vectors.length !== flat.length) return null;
  const centroids: Record<string, number[]> = {};
  flat.forEach((entry, index) => {
    const vector = vectors[index]!;
    const centroid = centroids[entry.intent];
    if (!centroid) {
      centroids[entry.intent] = [...vector];
      return;
    }
    for (let i = 0; i < centroid.length; i += 1) centroid[i] = (centroid[i]! + vector[i]!) / 2;
  });
  await env.CACHE.put("semantic:prototypes:v1", JSON.stringify(centroids), {
    expirationTtl: PROTOTYPE_TTL_SECONDS,
  });
  return centroids;
}

function promptText(request: CanonicalRequest): string {
  const lastUser = [...request.messages].reverse().find((message) => message.role === "user");
  const system = request.messages.find((message) => message.role === "system");
  return `${system?.content.slice(0, 400) ?? ""}\n${lastUser?.content.slice(0, 1_200) ?? ""}`.trim();
}

export async function semanticRoutingEnabled(env: Env): Promise<boolean> {
  const settings = await allSettings(env.DB);
  return settings["routing.semantic"] !== "false" && Boolean(env.AI);
}

export interface SemanticDecision {
  intent: Intent;
  score: number;
  requirements: Partial<ModelCapabilities> & { minContextTokens?: number };
}

/** Returns null when embeddings are unavailable or the prompt is too short to classify. */
export async function detectIntent(env: Env, request: CanonicalRequest): Promise<SemanticDecision | null> {
  const text = promptText(request);
  if (text.replace(/\s+/g, " ").length < 12) return null;
  try {
    const key = `semantic:prompt:${await digest(text)}`;
    let vector = (await env.CACHE.get(key, "json")) as number[] | null;
    if (!vector) {
      const [embedded] = await embed(env, [text]);
      if (!embedded) return null;
      vector = embedded;
      await env.CACHE.put(key, JSON.stringify(vector), { expirationTtl: PROMPT_TTL_SECONDS });
    }
    const prototypes = await prototypeVectors(env);
    if (!prototypes) return null;
    const match: IntentMatch | null = matchIntent(vector, prototypes as Record<Intent, number[]>);
    if (!match) return null;
    return { intent: match.intent, score: match.score, requirements: match.requirements };
  } catch {
    // Semantic routing is an optimisation: an embedding failure must never fail the request.
    return null;
  }
}

export function withSemanticRequirements(
  base: Partial<ModelCapabilities> & { minContextTokens?: number },
  decision: SemanticDecision | null,
): Partial<ModelCapabilities> & { minContextTokens?: number } {
  return decision ? mergeRequirements(base, decision.requirements) : base;
}
