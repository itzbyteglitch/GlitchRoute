import { DEFAULT_RETRY_POLICY, RETRYABLE_STATUS } from "@glitchroute/shared";

export interface AttemptOutcome {
  status: number;
  retryable?: boolean;
  retryAfterMs?: number;
}

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUS.has(status);
}

export function shouldRetry(outcome: AttemptOutcome, attempt: number, maxAttempts = DEFAULT_RETRY_POLICY.maxAttempts) {
  if (attempt >= maxAttempts) return false;
  if (outcome.retryable !== undefined) return outcome.retryable;
  return isRetryableStatus(outcome.status);
}

export function backoffDelay(attempt: number, retryAfterMs?: number): number {
  if (retryAfterMs && retryAfterMs > 0) {
    return Math.min(retryAfterMs, DEFAULT_RETRY_POLICY.maxDelayMs);
  }
  const exp = DEFAULT_RETRY_POLICY.baseDelayMs * 2 ** Math.max(0, attempt - 1);
  return Math.min(exp, DEFAULT_RETRY_POLICY.maxDelayMs);
}

export function cooldownFor(backoffLevel: number): number {
  const ms = DEFAULT_RETRY_POLICY.cooldownBaseMs * 2 ** Math.min(backoffLevel, 5);
  return Math.min(ms, DEFAULT_RETRY_POLICY.cooldownMaxMs);
}

export function parseRetryAfter(header: string | null): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}
