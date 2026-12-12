/**
 * Free-tier classification.
 *
 * A model is only "free" when a price or eligibility source says so. A name that contains
 * "free" is a hint, never proof, so it lands in `inferred` and stays out of the free routing pool.
 */

export type FreeConfidence = "verified" | "provider" | "manual" | "inferred" | "unknown";

export interface FreeClassification {
  freeTier: boolean | null;
  confidence: FreeConfidence;
  reason: string;
  source: string;
}

export interface ClassificationInput {
  inputCostPerMTok: number;
  outputCostPerMTok: number;
  /** False when the provider publishes no price for the model and 0 is a placeholder. */
  pricingKnown: boolean;
  /** The provider definition itself is a free/keyless tier (for example Pollinations). */
  providerFreeTier?: boolean;
  modelId: string;
  override?: { freeTier: boolean | null; reason?: string };
}

const FREE_MARKER = /(^|[^a-z])(free|freebie|zero-cost)([^a-z]|$)/i;

export function classifyFreeTier(input: ClassificationInput): FreeClassification {
  const source = "pricing";
  if (input.override) {
    return {
      freeTier: input.override.freeTier,
      confidence: "manual",
      reason: input.override.reason ?? "Set by an administrator",
      source: "manual",
    };
  }

  if (input.pricingKnown) {
    const free = input.inputCostPerMTok <= 0 && input.outputCostPerMTok <= 0;
    return free
      ? {
          freeTier: true,
          confidence: input.providerFreeTier ? "provider" : "verified",
          reason: input.providerFreeTier
            ? "Provider offers this model on a free tier with no token price"
            : "Provider lists a zero price for input and output tokens",
          source,
        }
      : {
          freeTier: false,
          confidence: "verified",
          reason: `Provider lists a paid price (${input.inputCostPerMTok}/${input.outputCostPerMTok} per Mtok)`,
          source,
        };
  }

  if (FREE_MARKER.test(input.modelId)) {
    return {
      freeTier: null,
      confidence: "inferred",
      reason: "The model id mentions free, but no pricing or eligibility metadata confirms it",
      source: "name",
    };
  }

  return {
    freeTier: null,
    confidence: "unknown",
    reason: "No pricing or eligibility metadata for this model",
    source,
  };
}

/** Only metadata-backed free models join the free pool; uncertain ones stay out by design. */
export function isFreeEligible(model: {
  freeTier: boolean | null;
  freeConfidence: FreeConfidence;
}): boolean {
  if (model.freeTier !== true) return false;
  return (
    model.freeConfidence === "verified" ||
    model.freeConfidence === "provider" ||
    model.freeConfidence === "manual"
  );
}

export function freeTierLabel(model: {
  freeTier: boolean | null;
  freeConfidence: FreeConfidence;
}): "free-verified" | "free-provider" | "possibly-free" | "paid" | "unknown" {
  if (model.freeTier === true) {
    if (model.freeConfidence === "manual") return "free-verified";
    return model.freeConfidence === "provider" ? "free-provider" : "free-verified";
  }
  if (model.freeTier === false) return "paid";
  return model.freeConfidence === "inferred" ? "possibly-free" : "unknown";
}
