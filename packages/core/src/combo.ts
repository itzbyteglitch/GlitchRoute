import type { ComboRecord } from "./resolver";

export function validateCombo(combo: ComboRecord, allCombos: ComboRecord[], depth = 0): string[] {
  const problems: string[] = [];
  if (!combo.name) problems.push("Combo name is required");
  if (combo.candidates.length === 0) problems.push("Combo needs at least one candidate");
  if (depth > 8) {
    problems.push("Combo nesting is too deep");
    return problems;
  }
  for (const candidate of combo.candidates) {
    if (!candidate.model) problems.push("Every candidate needs a model");
    if (candidate.weight <= 0) problems.push(`Candidate ${candidate.model} needs a positive weight`);
    const nested = allCombos.find(
      (c) => c.id !== combo.id && c.name === candidate.model && c.enabled,
    );
    if (nested) {
      if (nested.name === combo.name) problems.push("A combo cannot reference itself");
      else problems.push(...validateCombo(nested, allCombos, depth + 1));
    }
  }
  return [...new Set(problems)];
}

export function orderCandidates<T extends { position: number }>(candidates: T[]): T[] {
  return [...candidates].sort((a, b) => a.position - b.position);
}
