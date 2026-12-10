import type { CanonicalRequest, CanonicalTool } from "@glitchroute/shared";

/**
 * Deterministic request compaction. It never rewrites meaning: it removes characters the model
 * does not need (zero-width marks, trailing spaces, runs of blank lines) and drops tool definitions
 * that are duplicated verbatim. Savings are reported so the caller can log them.
 */

export interface CompressionResult {
  request: CanonicalRequest;
  charsBefore: number;
  charsAfter: number;
  toolDuplicates: number;
}

const ZERO_WIDTH = /[\u200B-\u200D\uFEFF]/g;
const BLANK_RUNS = /\n{3,}/g;

function compactText(text: string): string {
  return text
    .replace(ZERO_WIDTH, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(BLANK_RUNS, "\n\n")
    .trim();
}

function toolSignature(tool: CanonicalTool): string {
  return JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters });
}

export function compressRequest(request: CanonicalRequest): CompressionResult {
  const charsBefore = JSON.stringify(request.messages).length + (request.tools ? JSON.stringify(request.tools).length : 0);

  const messages = request.messages.map((message) => {
    if (typeof message.content !== "string") return message;
    const compacted = compactText(message.content);
    return compacted === message.content ? message : { ...message, content: compacted };
  });

  let tools = request.tools;
  let toolDuplicates = 0;
  if (tools && tools.length > 1) {
    const seen = new Set<string>();
    tools = tools.filter((tool) => {
      const signature = toolSignature(tool);
      if (seen.has(signature)) {
        toolDuplicates += 1;
        return false;
      }
      seen.add(signature);
      return true;
    });
  }

  const charsAfter = JSON.stringify(messages).length + (tools ? JSON.stringify(tools).length : 0);

  return {
    request: { ...request, messages, tools },
    charsBefore,
    charsAfter,
    toolDuplicates,
  };
}

/** Rough token delta for the ledger, using the same 4-chars-per-token heuristic as the gateway. */
export function tokensSaved(result: CompressionResult): number {
  return Math.max(0, Math.round((result.charsBefore - result.charsAfter) / 4));
}
