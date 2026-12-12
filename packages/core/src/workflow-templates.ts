/** Starter workflows. Every one is a real graph the interpreter can run, not a picture. */
import type { NodeKind, WorkflowEdge, WorkflowGraph, WorkflowNode } from "./workflow";

interface NodeSpec {
  id: string;
  kind: NodeKind;
  config?: Record<string, unknown>;
  at: [number, number];
}

function node({ id, kind, config, at }: NodeSpec): WorkflowNode {
  return { id, type: "routeNode", position: { x: at[0], y: at[1] }, data: { kind, config: config ?? {} } };
}

function edge(source: string, target: string, sourceHandle?: "true" | "false", label?: string): WorkflowEdge {
  return {
    id: `${source}-${sourceHandle ?? "next"}-${target}`,
    source,
    target,
    sourceHandle: sourceHandle ?? null,
    targetHandle: null,
    ...(label ? { label } : {}),
  };
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  summary: string;
  aliases: string[];
  graph: WorkflowGraph;
}

const freeRouter: WorkflowGraph = {
  nodes: [
    node({ id: "start", kind: "start", at: [0, 160] }),
    node({ id: "context", kind: "context", config: { requireStreaming: false }, at: [220, 160] }),
    node({ id: "free", kind: "free-eligibility", config: { categories: ["verified", "provider", "manual"] }, at: [440, 160] }),
    node({ id: "select", kind: "select-model", config: { mode: "free" }, at: [660, 80] }),
    node({ id: "health", kind: "account-health", config: { requireHealthy: true }, at: [880, 80] }),
    node({ id: "strategy", kind: "strategy", config: { strategy: "auto" }, at: [1100, 80] }),
    node({ id: "send", kind: "send", at: [1320, 80] }),
    node({ id: "error", kind: "error", config: { message: "No model has confirmed free eligibility. Add a free-tier account or classify a model by hand." }, at: [660, 260] }),
    node({ id: "no-account", kind: "error", config: { message: "A free model exists, but every account that can serve it is disabled, cooling down or unhealthy." }, at: [880, 300] }),
  ],
  edges: [edge("start", "context"), edge("context", "free"), edge("free", "select", "true", "Yes"), edge("free", "error", "false", "No"), edge("select", "health"), edge("health", "strategy", "true", "Yes"), edge("health", "no-account", "false", "No"), edge("strategy", "send")],
};

const codingRouter: WorkflowGraph = {
  nodes: [
    node({ id: "start", kind: "start", at: [0, 160] }),
    node({ id: "caps", kind: "capability-match", config: { capabilities: ["tools", "structuredOutput"] }, at: [220, 160] }),
    node({ id: "health", kind: "account-health", config: { requireHealthy: true }, at: [440, 80] }),
    node({ id: "strategy", kind: "strategy", config: { strategy: "auto" }, at: [660, 80] }),
    node({ id: "send", kind: "send", at: [880, 80] }),
    node({ id: "error", kind: "error", config: { message: "No connected model advertises tool use and structured output." }, at: [440, 260] }),
    node({ id: "no-account", kind: "error", config: { message: "A coding model exists, but no healthy account can serve it right now." }, at: [660, 260] }),
  ],
  edges: [edge("start", "caps"), edge("caps", "health", "true", "Yes"), edge("caps", "error", "false", "No"), edge("health", "strategy", "true", "Yes"), edge("health", "no-account", "false", "No"), edge("strategy", "send")],
};

const fastest: WorkflowGraph = {
  nodes: [
    node({ id: "start", kind: "start", at: [0, 140] }),
    node({ id: "health", kind: "account-health", config: { requireHealthy: true }, at: [220, 140] }),
    node({ id: "strategy", kind: "strategy", config: { strategy: "p2c" }, at: [440, 140] }),
    node({ id: "send", kind: "send", at: [660, 140] }),
    node({ id: "no-account", kind: "error", config: { message: "No healthy account is available. Check provider credentials and cooldowns." }, at: [440, 300] }),
  ],
  edges: [edge("start", "health"), edge("health", "strategy", "true", "Yes"), edge("health", "no-account", "false", "No"), edge("strategy", "send")],
};

const costOptimized: WorkflowGraph = {
  nodes: [
    node({ id: "start", kind: "start", at: [0, 140] }),
    node({ id: "quota", kind: "quota", config: { minRemainingFraction: 0.05 }, at: [220, 140] }),
    node({ id: "strategy", kind: "strategy", config: { strategy: "cost-optimized" }, at: [440, 140] }),
    node({ id: "send", kind: "send", at: [660, 140] }),
    node({ id: "low-quota", kind: "error", config: { message: "Every account is below the configured quota floor." }, at: [440, 300] }),
  ],
  edges: [edge("start", "quota"), edge("quota", "strategy", "true", "Yes"), edge("quota", "low-quota", "false", "No"), edge("strategy", "send")],
};

const highAvailability: WorkflowGraph = {
  nodes: [
    node({ id: "start", kind: "start", at: [0, 140] }),
    node({ id: "health", kind: "account-health", config: { requireHealthy: true }, at: [220, 140] }),
    node({ id: "fallback", kind: "fallback", config: { maxAttempts: 3 }, at: [440, 140] }),
    node({ id: "cooldown", kind: "cooldown", config: { seconds: 30 }, at: [660, 140] }),
    node({ id: "send", kind: "send", at: [880, 140] }),
    node({ id: "no-account", kind: "error", config: { message: "No healthy account is available for this request." }, at: [660, 300] }),
  ],
  edges: [edge("start", "health"), edge("health", "fallback", "true", "Yes"), edge("health", "no-account", "false", "No"), edge("fallback", "cooldown"), edge("cooldown", "send")],
};

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: "free-router",
    name: "Free Model Router",
    summary: "Only models with confirmed free evidence. If none exist, the request fails instead of quietly costing money.",
    aliases: ["free-router"],
    graph: freeRouter,
  },
  {
    id: "coding-router",
    name: "Coding Router",
    summary: "Requires tool use and structured output, prefers healthy accounts, then scores what is left.",
    aliases: ["coding-router"],
    graph: codingRouter,
  },
  {
    id: "fastest",
    name: "Fastest Available",
    summary: "Power-of-two-choices over healthy accounts, using measured latency where the gateway has it.",
    aliases: ["fastest"],
    graph: fastest,
  },
  {
    id: "cost",
    name: "Cost-Optimized",
    summary: "Skips accounts that are nearly out of quota, then takes the lowest known blended price.",
    aliases: ["cheap-route"],
    graph: costOptimized,
  },
  {
    id: "high-availability",
    name: "High Availability",
    summary: "Healthy accounts only, three attempts, and a short cooldown for whatever fails.",
    aliases: [],
    graph: highAvailability,
  },
];
