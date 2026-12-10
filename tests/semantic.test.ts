import { describe, expect, it } from "vitest";
import { INTENT_PROTOTYPES, cosine, matchIntent, mergeRequirements } from "@glitchroute/core";

/** Unit vectors keep the expectation exact: the classifier only has to pick the closest prototype. */
function axis(index: number, size = 8): number[] {
  return Array.from({ length: size }, (_, position) => (position === index ? 1 : 0));
}

describe("semantic intent matching", () => {
  it("scores identical vectors as 1 and orthogonal ones as 0", () => {
    expect(cosine(axis(0), axis(0))).toBeCloseTo(1);
    expect(cosine(axis(0), axis(1))).toBeCloseTo(0);
  });

  it("picks the closest prototype and returns its requirements", () => {
    const prototypes = {
      code: axis(0),
      reasoning: axis(1),
      "long-form": axis(2),
      extraction: axis(3),
      conversation: axis(4),
    } as Record<(typeof INTENT_PROTOTYPES)[number]["intent"], number[]>;
    const match = matchIntent(axis(0), prototypes);
    expect(match?.intent).toBe("code");
    expect(match?.requirements.tools).toBe(true);
  });

  it("returns null when nothing is close enough", () => {
    const prototypes = { code: axis(0) } as never;
    expect(matchIntent(axis(5), prototypes)).toBeNull();
  });

  it("keeps the larger context requirement when merging", () => {
    const merged = mergeRequirements({ minContextTokens: 8_000, vision: true }, { minContextTokens: 32_000 });
    expect(merged.minContextTokens).toBe(32_000);
    expect(merged.vision).toBe(true);
  });
});
