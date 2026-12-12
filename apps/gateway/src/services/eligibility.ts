import { classifyFreeTier, type FreeConfidence } from "@glitchroute/core";
import { getProviderDefinition } from "@glitchroute/providers";
import { listModels, setModelFreeTier } from "@glitchroute/storage";
import type { Env } from "../env";

/**
 * A provider is "keyless free" when it needs no credential and is not a metered binding:
 * a zero price there means free, not unknown.
 */
function isKeylessFree(catalogId: string): boolean {
  const definition = getProviderDefinition(catalogId);
  if (!definition) return false;
  return definition.authKind === "none" && definition.transport !== "binding";
}

export async function reclassifyModels(env: Env, onlyProviderId?: string) {
  const [providers, models] = await Promise.all([
    env.DB.prepare("SELECT id, catalog_id FROM providers").all<{ id: string; catalog_id: string }>(),
    listModels(env.DB),
  ]);
  const keyless = new Set(
    (providers.results ?? []).filter((p) => isKeylessFree(p.catalog_id)).map((p) => p.id),
  );

  const tally = { free: 0, paid: 0, unknown: 0 };
  for (const model of models) {
    if (onlyProviderId && model.provider_id !== onlyProviderId) continue;
    // A manual override is an explicit decision and survives a reclassification pass.
    if (model.free_confidence === "manual") continue;
    const pricingKnown =
      model.input_cost_per_mtok > 0 || model.output_cost_per_mtok > 0 || keyless.has(model.provider_id);
    const result = classifyFreeTier({
      inputCostPerMTok: model.input_cost_per_mtok,
      outputCostPerMTok: model.output_cost_per_mtok,
      pricingKnown,
      providerFreeTier: keyless.has(model.provider_id),
      modelId: model.model_id,
    });
    await setModelFreeTier(env.DB, model.id, {
      freeTier: result.freeTier,
      confidence: result.confidence,
      reason: result.reason,
      source: result.source,
      pricingKnown,
    });
    if (result.freeTier === true) tally.free += 1;
    else if (result.freeTier === false) tally.paid += 1;
    else tally.unknown += 1;
  }
  return { scanned: onlyProviderId ? models.filter((m) => m.provider_id === onlyProviderId).length : models.length, ...tally };
}

export function manualClassification(freeTier: boolean | null, reason: string): {
  freeTier: boolean | null;
  confidence: FreeConfidence;
  reason: string;
  source: string;
} {
  return { freeTier, confidence: "manual", reason, source: "manual" };
}
