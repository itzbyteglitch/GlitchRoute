import type { ModelCapabilities } from "@glitchroute/shared";

/**
 * Semantic intent routing. Keyword rules misread short prompts ("fix this" vs "explain this"), so
 * the prompt is embedded and matched against intent prototypes; the winning intent decides which
 * capabilities a candidate must have.
 */

export type Intent = "code" | "reasoning" | "long-form" | "conversation" | "extraction";

export interface IntentPrototype {
  intent: Intent;
  samples: string[];
  requirements: Partial<ModelCapabilities> & { minContextTokens?: number };
}

export const INTENT_PROTOTYPES: IntentPrototype[] = [
  {
    intent: "code",
    samples: [
      "Fix this TypeScript error in my React component",
      "Write a SQL query that joins orders and customers",
      "Refactor this function and add unit tests",
      "Why does this stack trace fail at runtime",
    ],
    requirements: { tools: true, structuredOutput: true },
  },
  {
    intent: "reasoning",
    samples: [
      "Prove that this algorithm runs in linear time",
      "Compare the trade-offs of two architectures and recommend one",
      "Plan a migration with risks and rollback steps",
      "Solve this math problem step by step",
    ],
    requirements: {},
  },
  {
    intent: "long-form",
    samples: [
      "Summarise this contract and list the obligations",
      "Write a detailed report from these meeting notes",
      "Explain the document section by section",
      "Draft a long article about distributed systems",
    ],
    requirements: { minContextTokens: 32_000 },
  },
  {
    intent: "extraction",
    samples: [
      "Extract the invoice total and due date as JSON",
      "Return the fields from this form as structured data",
      "Classify these support tickets into categories",
      "Pull out every email address from the text",
    ],
    requirements: { structuredOutput: true },
  },
  {
    intent: "conversation",
    samples: ["hi there", "what can you do", "thanks, that helps", "tell me a short joke"],
    requirements: {},
  },
];

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export interface IntentMatch {
  intent: Intent;
  score: number;
  requirements: Partial<ModelCapabilities> & { minContextTokens?: number };
}

/** Picks the intent whose prototype is closest; the score is the winning cosine similarity. */
export function matchIntent(
  promptVector: number[],
  prototypeVectors: Record<Intent, number[]>,
  threshold = 0.28,
): IntentMatch | null {
  let best: { prototype: IntentPrototype; score: number } | null = null;
  for (const prototype of INTENT_PROTOTYPES) {
    const vector = prototypeVectors[prototype.intent];
    if (!vector) continue;
    const score = cosine(promptVector, vector);
    if (!best || score > best.score) best = { prototype, score };
  }
  if (!best || best.score < threshold) return null;
  return { intent: best.prototype.intent, score: best.score, requirements: best.prototype.requirements };
}

/** Merges intent requirements into what the client already asked for, without dropping either. */
export function mergeRequirements(
  base: Partial<ModelCapabilities> & { minContextTokens?: number },
  extra: Partial<ModelCapabilities> & { minContextTokens?: number },
): Partial<ModelCapabilities> & { minContextTokens?: number } {
  return {
    ...base,
    ...extra,
    minContextTokens: Math.max(base.minContextTokens ?? 0, extra.minContextTokens ?? 0) || undefined,
  };
}
