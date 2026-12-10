import { describe, expect, it } from "vitest";
import { compressRequest, tokensSaved } from "@glitchroute/core";
import { candidate } from "./fixtures";
import type { CanonicalRequest } from "@glitchroute/shared";

function request(overrides: Partial<CanonicalRequest> = {}): CanonicalRequest {
  return {
    model: "auto",
    messages: [{ role: "user", content: "hello" }],
    stream: false,
    passthrough: {},
    requirements: {},
    ...overrides,
  };
}

describe("request compaction", () => {
  it("trims trailing spaces, zero-width marks and blank-line runs", () => {
    const result = compressRequest(
      request({ messages: [{ role: "system", content: "  keep\u200B me  \n\n\n\nsecond line   " }] }),
    );
    expect(result.request.messages[0]!.content).toBe("keep me\n\nsecond line");
    expect(result.charsAfter).toBeLessThan(result.charsBefore);
  });

  it("drops verbatim duplicate tool definitions", () => {
    const tool = { name: "search", description: "Search the web", parameters: { type: "object" } };
    const result = compressRequest(request({ tools: [tool, { ...tool }, { ...tool, name: "other" }] }));
    expect(result.request.tools).toHaveLength(2);
    expect(result.toolDuplicates).toBe(1);
  });

  it("leaves an already compact request untouched", () => {
    const clean = request();
    const result = compressRequest(clean);
    expect(result.request.messages).toEqual(clean.messages);
    expect(tokensSaved(result)).toBe(0);
  });

  it("keeps the candidate fixture routable (sanity check on imports)", () => {
    expect(candidate().accountId).toBe("account-a");
  });
});
