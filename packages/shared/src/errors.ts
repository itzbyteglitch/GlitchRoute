export type ErrorCategory =
  | "invalid_request"
  | "authentication"
  | "permission"
  | "not_found"
  | "rate_limit"
  | "timeout"
  | "provider_error"
  | "routing_failure"
  | "quota_exceeded"
  | "conflict"
  | "internal";

const STATUS: Record<ErrorCategory, number> = {
  invalid_request: 400,
  authentication: 401,
  permission: 403,
  not_found: 404,
  conflict: 409,
  rate_limit: 429,
  quota_exceeded: 429,
  timeout: 504,
  provider_error: 502,
  routing_failure: 503,
  internal: 500,
};

export class GatewayError extends Error {
  readonly category: ErrorCategory;
  readonly status: number;
  readonly retryable: boolean;
  readonly details?: unknown;
  readonly providerStatus?: number;

  constructor(
    category: ErrorCategory,
    message: string,
    options: { retryable?: boolean; details?: unknown; providerStatus?: number } = {},
  ) {
    super(message);
    this.name = "GatewayError";
    this.category = category;
    this.status = STATUS[category];
    this.retryable = options.retryable ?? false;
    this.details = options.details;
    this.providerStatus = options.providerStatus;
  }

  static badRequest(message: string, details?: unknown) {
    return new GatewayError("invalid_request", message, { details });
  }
  static unauthorized(message = "Invalid or missing credentials") {
    return new GatewayError("authentication", message);
  }
  static forbidden(message = "Forbidden") {
    return new GatewayError("permission", message);
  }
  static notFound(message = "Not found") {
    return new GatewayError("not_found", message);
  }
  static conflict(message: string) {
    return new GatewayError("conflict", message);
  }
  static internal(message = "Internal error") {
    return new GatewayError("internal", message);
  }
  static routing(message: string, details?: unknown) {
    return new GatewayError("routing_failure", message, { details });
  }
}

export function toGatewayError(err: unknown): GatewayError {
  if (err instanceof GatewayError) return err;
  if (err instanceof Error) return new GatewayError("internal", err.message);
  return new GatewayError("internal", "Unknown error");
}

/** OpenAI-compatible error envelope so existing clients parse failures correctly. */
export function openAiErrorBody(err: GatewayError, requestId: string) {
  return {
    error: {
      message: err.message,
      type: err.category === "invalid_request" ? "invalid_request_error" : "gateway_error",
      code: err.category,
      param: null,
      request_id: requestId,
    },
  };
}

export function anthropicErrorBody(err: GatewayError, requestId: string) {
  return {
    type: "error",
    error: { type: mapAnthropicType(err.category), message: err.message },
    request_id: requestId,
  };
}

function mapAnthropicType(category: ErrorCategory): string {
  switch (category) {
    case "invalid_request":
      return "invalid_request_error";
    case "authentication":
      return "authentication_error";
    case "permission":
      return "permission_error";
    case "not_found":
      return "not_found_error";
    case "rate_limit":
    case "quota_exceeded":
      return "rate_limit_error";
    case "timeout":
      return "timeout_error";
    default:
      return "api_error";
  }
}
