import { GatewayError, MODEL_ALIASES, ROUTING_PROFILES } from "@glitchroute/shared";
import type { ApiKeyPolicy } from "@glitchroute/storage";
import type { ClientIdentity } from "./client";

/**
 * One place decides what an API key may reach. Routes call `assertIdentifierAllowed` to reject an
 * explicit model early, and the executor calls `assertRouteAllowed` on the resolved route, so a
 * combo step, an alias, a workflow or `auto` cannot widen what the key was granted.
 */

export interface NormalizedPolicy {
  /** Lowercased names, or null when the key is unrestricted. */
  allowedModels: Set<string> | null;
  allowedCombos: Set<string> | null;
}

/** Names whose meaning is decided by the resolver, so they are filtered after routing, not before. */
const DEFERRED_IDENTIFIERS = new Set<string>([
  "auto",
  ...ROUTING_PROFILES.map((profile) => profile.id.toLowerCase()),
  ...Object.keys(MODEL_ALIASES),
]);

function normalizeList(value: unknown, field: string): Set<string> | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) {
    // Fail closed: a policy we cannot read is not an unrestricted policy.
    throw GatewayError.forbidden(`This API key's ${field} policy is malformed`);
  }
  const entries = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string") {
      throw GatewayError.forbidden(`This API key's ${field} policy is malformed`);
    }
    const name = entry.trim().toLowerCase();
    if (name) entries.add(name);
  }
  return entries.size > 0 ? entries : null;
}

export function normalizePolicy(policy: ApiKeyPolicy): NormalizedPolicy {
  return {
    allowedModels: normalizeList(policy.allowed_models, "model"),
    allowedCombos: normalizeList(policy.allowed_combos, "combo"),
  };
}

/** Rejects a named model or combo that the key was not granted. Routing keywords resolve later. */
export function assertIdentifierAllowed(identity: ClientIdentity, identifier: string): void {
  const policy = normalizePolicy(identity.policy);
  if (!policy.allowedModels && !policy.allowedCombos) return;
  const name = identifier.trim().toLowerCase();
  if (!name) throw GatewayError.badRequest("A model name is required");
  if (policy.allowedModels?.has(name) || policy.allowedCombos?.has(name)) return;
  if (DEFERRED_IDENTIFIERS.has(name)) return;
  throw GatewayError.forbidden(`This API key is not permitted to use model "${identifier}"`);
}

/**
 * Returns the candidates the key may use and throws when none remain. A combo is checked by name,
 * and its steps are checked individually, so expanding a combo cannot reach a model the key was
 * never granted.
 */
export interface RouteLike<T extends { model: string; upstreamModel: string }> {
  kind: "model" | "combo" | "alias" | "auto" | "profile" | "workflow";
  label: string;
  candidates: T[];
}

export function assertRouteAllowed<T extends { model: string; upstreamModel: string }>(
  identity: ClientIdentity,
  route: RouteLike<T>,
): T[] {
  const policy = normalizePolicy(identity.policy);
  if (route.kind === "combo" && policy.allowedCombos && !policy.allowedCombos.has(route.label.toLowerCase())) {
    throw GatewayError.forbidden(`This API key is not permitted to use combo "${route.label}"`);
  }
  if (!policy.allowedModels) return route.candidates;
  const allowed = policy.allowedModels;
  const permitted = route.candidates.filter(
    (candidate) => allowed.has(candidate.model.toLowerCase()) || allowed.has(candidate.upstreamModel.toLowerCase()),
  );
  if (permitted.length === 0) {
    const requested = route.label;
    throw GatewayError.forbidden(
      `This API key is not permitted to use any model behind "${requested}"`,
    );
  }
  return permitted;
}
