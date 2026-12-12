import type { NodeKind } from "@glitchroute/core";

export type FieldType =
  | "text"
  | "number"
  | "select"
  | "list"
  | "boolean"
  | "textarea"
  | "providers"
  | "models"
  | "accounts"
  | "capabilities"
  | "freeCategories"
  | "strategies";

export interface FieldSpec {
  key: string;
  label: string;
  type: FieldType;
  hint?: string;
  options?: Array<{ value: string; label: string }>;
  min?: number;
  max?: number;
}

export const CAPABILITY_OPTIONS = [
  { value: "chat", label: "Text generation" },
  { value: "streaming", label: "Streaming" },
  { value: "tools", label: "Tool / function calling" },
  { value: "structuredOutput", label: "Structured output" },
  { value: "vision", label: "Vision" },
  { value: "audioInput", label: "Audio input" },
  { value: "audioOutput", label: "Audio output" },
  { value: "embeddings", label: "Embeddings" },
  { value: "imageGeneration", label: "Image generation" },
];

export const FREE_CATEGORY_OPTIONS = [
  { value: "verified", label: "Verified free (published zero price)" },
  { value: "provider", label: "Provider-designated free" },
  { value: "manual", label: "Classified by hand" },
  { value: "inferred", label: "Possibly free (name only)" },
  { value: "unknown", label: "Unknown" },
];

export const STRATEGY_OPTIONS = [
  { value: "auto", label: "auto — rules + score" },
  { value: "p2c", label: "p2c — power of two choices" },
  { value: "cost-optimized", label: "cost-optimized — cheapest known price" },
  { value: "priority", label: "priority — lowest priority value" },
  { value: "round-robin", label: "round-robin" },
  { value: "weighted", label: "weighted — by account weight" },
  { value: "least-used", label: "least-used" },
  { value: "headroom", label: "headroom — most quota left" },
  { value: "quota-weighted", label: "quota-weighted" },
  { value: "context-optimized", label: "context-optimized" },
  { value: "cache-optimized", label: "cache-optimized" },
  { value: "lkgp", label: "lkgp — last known good" },
  { value: "fill-first", label: "fill-first" },
  { value: "random", label: "random" },
];

export const NODE_FIELDS: Record<NodeKind, FieldSpec[]> = {
  start: [],
  context: [
    {
      key: "requireStreaming",
      label: "Require streaming",
      type: "boolean",
      hint: "When on, a non-streaming request takes the No branch.",
    },
  ],
  "model-match": [
    {
      key: "operator",
      label: "Comparison",
      type: "select",
      options: [
        { value: "equals", label: "equals" },
        { value: "startsWith", label: "starts with" },
        { value: "contains", label: "contains" },
        { value: "regex", label: "matches pattern" },
      ],
    },
    { key: "value", label: "Value", type: "text", hint: "Compared against the model name the client sent." },
  ],
  "provider-match": [
    { key: "providerIds", label: "Providers", type: "providers", hint: "Yes when any of these providers still has a candidate." },
  ],
  "free-eligibility": [
    {
      key: "categories",
      label: "Accepted evidence",
      type: "freeCategories",
      hint: "Only the categories you tick count as free. Anything else takes the No branch.",
    },
  ],
  "capability-match": [{ key: "capabilities", label: "Required capabilities", type: "capabilities" }],
  "account-health": [
    { key: "requireHealthy", label: "Healthy accounts only", type: "boolean" },
  ],
  quota: [
    {
      key: "minRemainingFraction",
      label: "Minimum quota remaining (0–1)",
      type: "number",
      min: 0,
      max: 1,
      hint: "Accounts that do not report quota are treated as passing.",
    },
  ],
  "select-provider": [{ key: "providerIds", label: "Keep only these providers", type: "providers" }],
  "select-account": [{ key: "accountIds", label: "Keep only these accounts", type: "accounts" }],
  "select-model": [
    {
      key: "mode",
      label: "Selection",
      type: "select",
      options: [
        { value: "all", label: "Any eligible model" },
        { value: "free", label: "Free models only" },
        { value: "capability", label: "By capability" },
        { value: "specific", label: "Specific models" },
      ],
    },
    { key: "capabilities", label: "Capabilities", type: "capabilities" },
    { key: "models", label: "Model ids", type: "models" },
  ],
  "model-group": [{ key: "models", label: "Model ids in this group", type: "models" }],
  strategy: [{ key: "strategy", label: "Strategy", type: "strategies" }],
  fallback: [{ key: "maxAttempts", label: "Maximum attempts", type: "number", min: 1, max: 6 }],
  retry: [{ key: "maxAttempts", label: "Maximum attempts", type: "number", min: 1, max: 6 }],
  cooldown: [{ key: "seconds", label: "Rest seconds after a failure", type: "number", min: 1, max: 3600 }],
  exclude: [
    { key: "providerIds", label: "Exclude providers", type: "providers" },
    { key: "models", label: "Exclude models", type: "models" },
  ],
  timeout: [{ key: "ms", label: "Timeout (ms)", type: "number", min: 1000, max: 120000 }],
  send: [],
  return: [],
  error: [{ key: "message", label: "Message shown to the client", type: "textarea" }],
};

export const DEFAULT_CONFIG: Record<NodeKind, Record<string, unknown>> = {
  start: {},
  context: { requireStreaming: false },
  "model-match": { operator: "equals", value: "auto" },
  "provider-match": { providerIds: [] },
  "free-eligibility": { categories: ["verified", "provider", "manual"] },
  "capability-match": { capabilities: ["tools"] },
  "account-health": { requireHealthy: true },
  quota: { minRemainingFraction: 0.1 },
  "select-provider": { providerIds: [] },
  "select-account": { accountIds: [] },
  "select-model": { mode: "all" },
  "model-group": { models: [] },
  strategy: { strategy: "auto" },
  fallback: { maxAttempts: 2 },
  retry: { maxAttempts: 2 },
  cooldown: { seconds: 30 },
  exclude: { providerIds: [], models: [] },
  timeout: { ms: 30000 },
  send: {},
  return: {},
  error: { message: "No eligible route is available for this request." },
};
