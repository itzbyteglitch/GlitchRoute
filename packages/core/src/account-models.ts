import { isFreeEligible, type FreeConfidence } from "./eligibility";

export type ModelMode = "all" | "free" | "selected" | "filter";

export interface AccountModelPolicy {
  mode: ModelMode;
  include: string[];
  exclude: string[];
  selected: string[];
}

export interface PolicyModel {
  id: string;
  modelId: string;
  freeTier: boolean | null;
  freeConfidence: FreeConfidence;
}

export const DEFAULT_ACCOUNT_MODEL_POLICY: AccountModelPolicy = {
  mode: "all",
  include: [],
  exclude: [],
  selected: [],
};

export function normalizeModelMode(value: unknown): ModelMode {
  return value === "free" || value === "selected" || value === "filter" ? value : "all";
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

function matchesAny(model: PolicyModel, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    if (!pattern.trim()) return false;
    const re = globToRegExp(pattern);
    return re.test(model.modelId) || re.test(model.id);
  });
}

/** Decides whether one provider account may serve one model. */
export function allowsModel(policy: AccountModelPolicy, model: PolicyModel): boolean {
  if (model.freeTier === false && policy.mode === "free") return false;
  if (policy.exclude.length > 0 && matchesAny(model, policy.exclude)) return false;
  switch (policy.mode) {
    case "free":
      return isFreeEligible(model);
    case "selected":
      return policy.selected.includes(model.modelId) || policy.selected.includes(model.id);
    case "filter":
      return policy.include.length === 0 || matchesAny(model, policy.include);
    default:
      return true;
  }
}
