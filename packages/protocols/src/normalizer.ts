import { GatewayError, type CanonicalMessage, type CanonicalRequest } from "@glitchroute/shared";

export function normalizeRole(role: unknown): CanonicalMessage["role"] {
  switch (role) {
    case "system":
    case "developer":
    case "user":
    case "assistant":
    case "tool":
      return role;
    default:
      throw GatewayError.badRequest(`Unsupported message role: ${String(role)}`);
  }
}

export function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) return String((part as { text: unknown }).text);
        return "";
      })
      .join("");
  }
  if (content == null) return "";
  return String(content);
}

export function estimateTokens(request: CanonicalRequest): number {
  const chars = request.messages.reduce((sum, m) => {
    const text = typeof m.content === "string" ? m.content : JSON.stringify(m.content);
    return sum + text.length;
  }, 0);
  return Math.max(1, Math.ceil(chars / 4));
}

/** Detects routing-relevant requirements from a canonical request. */
export function inferRequirements(request: CanonicalRequest) {
  const hasImage = request.messages.some(
    (m) => Array.isArray(m.content) && m.content.some((p) => p.type === "image"),
  );
  return {
    chat: true,
    streaming: request.stream,
    tools: (request.tools?.length ?? 0) > 0,
    structuredOutput: request.responseFormat !== undefined,
    vision: hasImage,
    minContextTokens: undefined,
  };
}
