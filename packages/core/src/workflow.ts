/**
 * Visual routing workflows.
 *
 * The dashboard draws a graph; this module is the only thing that decides what the graph means.
 * It is pure: the caller builds the candidate pool from the catalogue, hands it in, and gets back
 * the filtered pool, the strategy and a step-by-step trace. The gateway never executes routing
 * logic in the browser, and this interpreter never talks to a provider.
 */
import { z } from "zod";
import {
  ROUTING_STRATEGIES,
  type Candidate,
  type ModelCapabilities,
  type RoutingStrategy,
} from "@glitchroute/shared";
import { isFreeEligible, type FreeConfidence } from "./eligibility";

export const WORKFLOW_SCHEMA_VERSION = 1;
export const MAX_WORKFLOW_NODES = 60;
export const MAX_WORKFLOW_EDGES = 120;

const CAPABILITY_KEYS = [
  "chat",
  "streaming",
  "tools",
  "structuredOutput",
  "vision",
  "audioInput",
  "audioOutput",
  "embeddings",
  "imageGeneration",
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

const FREE_CATEGORIES = ["verified", "provider", "manual", "inferred", "unknown"] as const;

const idList = z.array(z.string().trim().min(1).max(200)).max(50);

export const nodeConfigSchemas = {
  start: z.object({}).strict(),
  context: z.object({ requireStreaming: z.boolean().optional() }).strict(),
  "model-match": z
    .object({
      operator: z.enum(["equals", "startsWith", "contains", "regex"]),
      value: z.string().trim().min(1).max(200),
    })
    .strict(),
  "provider-match": z.object({ providerIds: idList }).strict(),
  "free-eligibility": z.object({ categories: z.array(z.enum(FREE_CATEGORIES)).min(1) }).strict(),
  "capability-match": z.object({ capabilities: z.array(z.enum(CAPABILITY_KEYS)).min(1) }).strict(),
  "account-health": z.object({ requireHealthy: z.boolean() }).strict(),
  quota: z.object({ minRemainingFraction: z.number().min(0).max(1) }).strict(),
  "select-provider": z.object({ providerIds: idList }).strict(),
  "select-account": z.object({ accountIds: z.array(z.string().min(1).max(80)).max(50) }).strict(),
  "select-model": z
    .object({
      mode: z.enum(["all", "free", "capability", "specific"]),
      models: idList.optional(),
      capabilities: z.array(z.enum(CAPABILITY_KEYS)).max(9).optional(),
    })
    .strict(),
  "model-group": z.object({ models: idList }).strict(),
  strategy: z.object({ strategy: z.enum(ROUTING_STRATEGIES as [RoutingStrategy, ...RoutingStrategy[]]) }).strict(),
  fallback: z.object({ maxAttempts: z.number().int().min(1).max(6) }).strict(),
  retry: z.object({ maxAttempts: z.number().int().min(1).max(6) }).strict(),
  cooldown: z.object({ seconds: z.number().int().min(1).max(3600) }).strict(),
  exclude: z.object({ providerIds: idList.optional(), models: idList.optional() }).strict(),
  timeout: z.object({ ms: z.number().int().min(1000).max(120_000) }).strict(),
  send: z.object({}).strict(),
  return: z.object({}).strict(),
  error: z.object({ message: z.string().max(300).optional() }).strict(),
} as const;

export type NodeKind = keyof typeof nodeConfigSchemas;
export type NodeConfig<K extends NodeKind = NodeKind> = z.infer<(typeof nodeConfigSchemas)[K]>;

export interface WorkflowNodeData {
  kind: NodeKind;
  title?: string;
  config: Record<string, unknown>;
}

export interface WorkflowNode {
  id: string;
  type: "routeNode";
  position: { x: number; y: number };
  data: WorkflowNodeData;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  /**
   * How the canvas positions were produced. "auto" means the editor may re-run its layout on open;
   * "manual" means a person placed the cards and those coordinates must survive a reload.
   */
  layout?: "auto" | "manual";
}

export const workflowNodeSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.literal("routeNode"),
  position: z.object({ x: z.number(), y: z.number() }),
  data: z.object({
    kind: z.enum(Object.keys(nodeConfigSchemas) as [NodeKind, ...NodeKind[]]),
    title: z.string().max(120).optional(),
    config: z.record(z.string(), z.unknown()),
  }),
});

export const workflowEdgeSchema = z.object({
  id: z.string().min(1).max(120),
  source: z.string().min(1).max(80),
  target: z.string().min(1).max(80),
  sourceHandle: z.string().max(40).nullable().optional(),
  targetHandle: z.string().max(40).nullable().optional(),
  label: z.string().max(60).optional(),
});

export const workflowGraphSchema = z
  .object({
    nodes: z.array(workflowNodeSchema).min(1).max(MAX_WORKFLOW_NODES),
    edges: z.array(workflowEdgeSchema).max(MAX_WORKFLOW_EDGES),
    layout: z.enum(["auto", "manual"]).optional(),
  })
  .strict();

/** Node presentation lives here so the canvas, the library and the docs cannot drift apart. */
export interface NodeDefinition {
  kind: NodeKind;
  label: string;
  category: "entry" | "condition" | "selection" | "reliability" | "output";
  description: string;
  terminal?: boolean;
  branches?: boolean;
}

export const NODE_DEFINITIONS: NodeDefinition[] = [
  { kind: "start", label: "Start", category: "entry", description: "Where the workflow begins. Exactly one per workflow." },
  { kind: "context", label: "Request context", category: "entry", description: "Expose properties of the incoming request, such as whether it asked for streaming." },
  { kind: "model-match", label: "Model match", category: "condition", description: "Check the model the client asked for.", branches: true },
  { kind: "provider-match", label: "Provider match", category: "condition", description: "Check which providers are still in the running.", branches: true },
  { kind: "free-eligibility", label: "Free eligibility", category: "condition", description: "Ask whether any remaining model is free, and with what evidence.", branches: true },
  { kind: "capability-match", label: "Capability match", category: "condition", description: "Require capabilities such as tools, vision or structured output.", branches: true },
  { kind: "account-health", label: "Account health", category: "condition", description: "Ask whether a healthy account can still serve the request.", branches: true },
  { kind: "quota", label: "Quota check", category: "condition", description: "Require a minimum share of quota remaining.", branches: true },
  { kind: "select-provider", label: "Select provider", category: "selection", description: "Narrow the pool to one or more providers." },
  { kind: "select-account", label: "Select account", category: "selection", description: "Narrow the pool to specific provider accounts." },
  { kind: "select-model", label: "Select model", category: "selection", description: "Choose how models are picked: all, free only, by capability or by id." },
  { kind: "model-group", label: "Model group", category: "selection", description: "Narrow the pool to a saved list of model ids." },
  { kind: "strategy", label: "Routing strategy", category: "selection", description: "Decide how the winning candidate is chosen from the pool." },
  { kind: "fallback", label: "Fallback", category: "reliability", description: "Allow the engine to try another candidate when the first fails." },
  { kind: "retry", label: "Retry", category: "reliability", description: "Set how many attempts a request may make." },
  { kind: "cooldown", label: "Cooldown", category: "reliability", description: "Skip an account for a while after it fails." },
  { kind: "exclude", label: "Exclude", category: "reliability", description: "Remove providers or models from the pool." },
  { kind: "timeout", label: "Timeout", category: "reliability", description: "Cap how long the request may take, within server limits." },
  { kind: "send", label: "Send request", category: "output", description: "Hand the chosen route to the gateway, which talks to the provider.", terminal: true },
  { kind: "return", label: "Return response", category: "output", description: "Finish successfully with the selected route.", terminal: true },
  { kind: "error", label: "Error output", category: "output", description: "Finish with a clear failure instead of falling back.", terminal: true },
];

export function nodeDefinition(kind: NodeKind): NodeDefinition {
  const found = NODE_DEFINITIONS.find((entry) => entry.kind === kind);
  if (!found) throw new Error(`Unknown node kind: ${kind}`);
  return found;
}

export interface ValidationIssue {
  severity: "error" | "warning" | "info";
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface GraphValidation {
  ok: boolean;
  issues: ValidationIssue[];
}

function outgoing(edges: WorkflowEdge[], nodeId: string) {
  return edges.filter((edge) => edge.source === nodeId);
}

function reachableFrom(nodes: WorkflowNode[], edges: WorkflowEdge[], startId: string) {
  const seen = new Set<string>([startId]);
  const queue = [startId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of outgoing(edges, current)) {
      if (seen.has(edge.target)) continue;
      seen.add(edge.target);
      queue.push(edge.target);
    }
  }
  return seen;
}

/** Detects a directed cycle and returns one concrete loop so the message can name it. */
function findCycle(nodes: WorkflowNode[], edges: WorkflowEdge[]): string[] | null {
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const visit = (id: string): string[] | null => {
    state.set(id, 1);
    stack.push(id);
    for (const edge of outgoing(edges, id)) {
      const next = state.get(edge.target) ?? 0;
      if (next === 1) {
        const from = stack.indexOf(edge.target);
        return [...stack.slice(from), edge.target];
      }
      if (next === 0) {
        const found = visit(edge.target);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, 2);
    return null;
  };
  for (const node of nodes) {
    if ((state.get(node.id) ?? 0) === 0) {
      const found = visit(node.id);
      if (found) return found;
    }
  }
  return null;
}

export function validateWorkflowGraph(raw: unknown): GraphValidation {
  const issues: ValidationIssue[] = [];
  const parsed = workflowGraphSchema.safeParse(raw);
  if (!parsed.success) {
    const rawNodes = Array.isArray((raw as { nodes?: unknown })?.nodes)
      ? ((raw as { nodes: Array<{ id?: unknown }> }).nodes ?? [])
      : [];
    for (const problem of parsed.error.issues.slice(0, 12)) {
      const path = problem.path.join(".");
      const nodeIndex = problem.path[0] === "nodes" && typeof problem.path[1] === "number" ? problem.path[1] : null;
      const nodeId = nodeIndex !== null && typeof rawNodes[nodeIndex]?.id === "string"
        ? (rawNodes[nodeIndex]!.id as string)
        : undefined;
      let message: string;
      if (path.endsWith("data.kind")) {
        message = "This node has a type the engine does not recognise. Add it from the node library.";
      } else if (path.includes("data.config") || path.includes("config")) {
        message = `A node's settings are invalid: ${problem.message}`;
      } else if (problem.path[0] === "edges") {
        message = `A connection is invalid: ${problem.message}`;
      } else if (problem.path[0] === "nodes" && problem.path.length === 1) {
        message = problem.message;
      } else {
        message = `${path || "graph"}: ${problem.message}`;
      }
      issues.push({ severity: "error", message, nodeId });
    }
    return { ok: false, issues };
  }
  const graph = parsed.data as WorkflowGraph;
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));

  const seenIds = new Set<string>();
  for (const node of graph.nodes) {
    if (seenIds.has(node.id)) {
      issues.push({ severity: "error", message: `Duplicate node id "${node.id}".`, nodeId: node.id });
    }
    seenIds.add(node.id);

    const schema = nodeConfigSchemas[node.data.kind];
    if (!schema) {
      issues.push({ severity: "error", message: `Unknown node type "${node.data.kind}".`, nodeId: node.id });
      continue;
    }
    const config = schema.safeParse(node.data.config ?? {});
    if (!config.success) {
      const detail = config.error.issues.map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`).join("; ");
      issues.push({
        severity: "error",
        message: `${nodeDefinition(node.data.kind).label}: ${detail}`,
        nodeId: node.id,
      });
    }
  }

  for (const edge of graph.edges) {
    if (!byId.has(edge.source)) {
      issues.push({ severity: "error", message: "An edge starts at a node that no longer exists.", edgeId: edge.id });
    }
    if (!byId.has(edge.target)) {
      issues.push({ severity: "error", message: "An edge points at a node that no longer exists.", edgeId: edge.id });
    }
    if (edge.source === edge.target) {
      issues.push({ severity: "error", message: "A node cannot connect to itself.", edgeId: edge.id });
    }
  }

  const starts = graph.nodes.filter((node) => node.data.kind === "start");
  if (starts.length === 0) issues.push({ severity: "error", message: "Add a Start node: every workflow needs one entry point." });
  if (starts.length > 1) {
    for (const extra of starts.slice(1)) {
      issues.push({ severity: "error", message: "Only one Start node is allowed.", nodeId: extra.id });
    }
  }

  const cycle = findCycle(graph.nodes, graph.edges);
  if (cycle) {
    const names = cycle.map((id) => byId.get(id)?.data.kind ?? id).join(" → ");
    issues.push({
      severity: "error",
      message: `Loops are not supported: ${names}. Remove one connection to make the graph acyclic.`,
      nodeId: cycle[0],
    });
  }

  for (const node of graph.nodes) {
    const definition = nodeDefinition(node.data.kind);
    const out = outgoing(graph.edges, node.id);
    if (definition.terminal) {
      if (out.length > 0) {
        issues.push({
          severity: "warning",
          message: `${definition.label} is an output, so nothing after it will run.`,
          nodeId: node.id,
        });
      }
      continue;
    }
    if (node.data.kind === "start" && out.length === 0) {
      issues.push({ severity: "error", message: "The Start node has no outgoing connection.", nodeId: node.id });
    }
    if (definition.branches) {
      const handles = new Set(out.map((edge) => edge.sourceHandle ?? "default"));
      if (!handles.has("true") || !handles.has("false")) {
        issues.push({
          severity: "error",
          message: `${definition.label} needs both a Yes and a No connection.`,
          nodeId: node.id,
        });
      }
    } else if (out.length === 0 && node.data.kind !== "start") {
      issues.push({
        severity: "warning",
        message: `${definition.label} has no outgoing connection, so the workflow stops here.`,
        nodeId: node.id,
      });
    }
  }

  if (starts.length === 1) {
    const reachable = reachableFrom(graph.nodes, graph.edges, starts[0]!.id);
    for (const node of graph.nodes) {
      if (!reachable.has(node.id)) {
        issues.push({
          severity: "warning",
          message: `${nodeDefinition(node.data.kind).label} is unreachable from Start.`,
          nodeId: node.id,
        });
      }
    }
    const outputs = [...reachable].filter((id) => {
      const kind = byId.get(id)?.data.kind;
      return kind === "send" || kind === "return";
    });
    if (outputs.length === 0) {
      issues.push({
        severity: "error",
        message: "The workflow has no successful output. Connect a Send request or Return response node.",
        nodeId: starts[0]!.id,
      });
    }
  }

  return { ok: !issues.some((issue) => issue.severity === "error"), issues };
}

export interface WorkflowTraceStep {
  nodeId: string;
  kind: NodeKind;
  status: "passed" | "failed" | "skipped" | "selected";
  detail: string;
}

export interface WorkflowPlan {
  strategy?: RoutingStrategy;
  freeOnly: boolean;
  freeCategories: FreeConfidence[];
  providers: string[];
  models: string[];
  accountIds: string[];
  requireHealthy: boolean;
  excludeProviders: string[];
  excludeModels: string[];
  minQuotaFraction?: number;
  maxAttempts: number;
  cooldownSeconds?: number;
  timeoutMs?: number;
}

export interface InterpretResult {
  ok: boolean;
  pool: Candidate[];
  plan: WorkflowPlan;
  trace: WorkflowTraceStep[];
  error?: { message: string; category: string; nodeId?: string };
}

const emptyPlan = (): WorkflowPlan => ({
  freeOnly: false,
  freeCategories: [],
  providers: [],
  models: [],
  accountIds: [],
  requireHealthy: false,
  excludeProviders: [],
  excludeModels: [],
  maxAttempts: 1,
});

function freeCategory(candidate: Candidate): FreeConfidence {
  return (candidate.freeConfidence ?? "unknown") as FreeConfidence;
}

function hasCapabilities(candidate: Candidate, required: CapabilityKey[]): boolean {
  const caps = candidate.capabilities as unknown as Record<string, boolean>;
  return required.every((key) => caps[key] === true);
}

function quotaFraction(candidate: Candidate): number | null {
  if (!candidate.quotaTotal || candidate.quotaTotal <= 0) return null;
  const used = candidate.quotaUsed ?? 0;
  return Math.max(0, Math.min(1, 1 - used / candidate.quotaTotal));
}

function cooldownActive(candidate: Candidate): boolean {
  return candidate.cooldownUntil != null && candidate.cooldownUntil > Date.now();
}

/** Applies a saved plan to a candidate pool; used when an alias resolves to a workflow. */
export function applyWorkflowPlan(plan: WorkflowPlan, candidates: Candidate[]): Candidate[] {
  return candidates.filter((candidate) => {
    if (plan.freeOnly && !isFreeEligible({ freeTier: candidate.freeTier ?? null, freeConfidence: freeCategory(candidate) })) {
      return false;
    }
    if (plan.freeCategories.length > 0 && !plan.freeCategories.includes(freeCategory(candidate))) return false;
    if (plan.providers.length > 0 && !plan.providers.includes(candidate.providerId)) return false;
    if (plan.models.length > 0 && !plan.models.includes(candidate.upstreamModel)) return false;
    if (plan.accountIds.length > 0 && !plan.accountIds.includes(candidate.accountId)) return false;
    if (plan.excludeProviders.includes(candidate.providerId)) return false;
    if (plan.excludeModels.includes(candidate.upstreamModel)) return false;
    if (plan.requireHealthy && !candidate.healthy) return false;
    if (cooldownActive(candidate)) return false;
    if (plan.minQuotaFraction !== undefined) {
      const fraction = quotaFraction(candidate);
      if (fraction !== null && fraction < plan.minQuotaFraction) return false;
    }
    return true;
  });
}

export interface InterpretInput {
  requestedModel: string;
  candidates: Candidate[];
  streaming?: boolean;
}

/**
 * Walks the graph from Start, narrowing the pool as it goes. Conditions never guess: a Yes/No
 * branch is taken from the pool that is actually available, and the trace records why.
 */
export function interpretWorkflow(graph: WorkflowGraph, input: InterpretInput): InterpretResult {
  const validation = validateWorkflowGraph(graph);
  const plan = emptyPlan();
  const trace: WorkflowTraceStep[] = [];
  if (!validation.ok) {
    return {
      ok: false,
      pool: [],
      plan,
      trace,
      error: { message: "The workflow is invalid.", category: "invalid_graph" },
    };
  }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const start = graph.nodes.find((node) => node.data.kind === "start")!;
  let pool = [...input.candidates];
  let current: WorkflowNode | undefined = start;
  const visited = new Set<string>();

  while (current) {
    if (visited.has(current.id)) {
      return {
        ok: false,
        pool,
        plan,
        trace,
        error: { message: "The workflow loops and cannot be executed.", category: "cycle", nodeId: current.id },
      };
    }
    visited.add(current.id);
    const config = (current.data.config ?? {}) as Record<string, unknown>;
    const definition = nodeDefinition(current.data.kind);
    const step = (status: WorkflowTraceStep["status"], detail: string) =>
      trace.push({ nodeId: current!.id, kind: current!.data.kind, status, detail });
    let nextHandle: string | null = null;
    let branch: "true" | "false" | null = null;

    switch (current.data.kind) {
      case "start":
        step("passed", `Requested model "${input.requestedModel}" with ${pool.length} candidate(s).`);
        break;
      case "context": {
        const requireStreaming = config.requireStreaming === true;
        if (requireStreaming && input.streaming === false) {
          step("failed", "This workflow requires streaming but the request asked for a single response.");
          branch = "false";
          break;
        }
        step("passed", requireStreaming ? "Request is streaming." : "Request context recorded.");
        break;
      }
      case "model-match": {
        const operator = String(config.operator ?? "equals");
        const value = String(config.value ?? "");
        const model = input.requestedModel;
        const matched =
          operator === "equals"
            ? model === value
            : operator === "startsWith"
              ? model.startsWith(value)
              : operator === "contains"
                ? model.includes(value)
                : (() => {
                    try {
                      return new RegExp(value, "i").test(model);
                    } catch {
                      return false;
                    }
                  })();
        step(matched ? "passed" : "failed", matched ? `"${model}" matches "${value}".` : `"${model}" does not match "${value}".`);
        branch = matched ? "true" : "false";
        break;
      }
      case "provider-match": {
        const ids = (config.providerIds as string[] | undefined) ?? [];
        const matched = pool.some((candidate) => ids.includes(candidate.providerId));
        step(matched ? "passed" : "failed", matched ? `Provider in ${ids.join(", ")} is available.` : `None of ${ids.join(", ") || "the listed providers"} is available.`);
        branch = matched ? "true" : "false";
        break;
      }
      case "free-eligibility": {
        const categories = ((config.categories as string[] | undefined) ?? ["verified", "provider"]) as FreeConfidence[];
        const matched = pool.some(
          (candidate) =>
            categories.includes(freeCategory(candidate)) &&
            (freeCategory(candidate) !== "inferred" && freeCategory(candidate) !== "unknown"
              ? candidate.freeTier === true
              : true),
        );
        const labels = categories.join(", ");
        step(matched ? "passed" : "failed", matched ? `A model with ${labels} evidence is available.` : `No model with ${labels} evidence is available.`);
        if (matched) {
          plan.freeCategories = categories;
          plan.freeOnly = categories.every((category) => category !== "inferred" && category !== "unknown");
        }
        branch = matched ? "true" : "false";
        break;
      }
      case "capability-match": {
        const required = ((config.capabilities as string[] | undefined) ?? []) as CapabilityKey[];
        const matched = pool.some((candidate) => hasCapabilities(candidate, required));
        step(matched ? "passed" : "failed", matched ? `A model offers ${required.join(", ")}.` : `No model offers ${required.join(", ")}.`);
        if (matched) pool = pool.filter((candidate) => hasCapabilities(candidate, required));
        branch = matched ? "true" : "false";
        break;
      }
      case "account-health": {
        const requireHealthy = config.requireHealthy !== false;
        const matched = requireHealthy ? pool.some((candidate) => candidate.healthy) : pool.length > 0;
        step(matched ? "passed" : "failed", matched ? "A healthy account is available." : "Every candidate is unhealthy or cooling down.");
        if (matched && requireHealthy) plan.requireHealthy = true;
        branch = matched ? "true" : "false";
        break;
      }
      case "quota": {
        const minimum = typeof config.minRemainingFraction === "number" ? config.minRemainingFraction : 0;
        const matched = pool.some((candidate) => {
          const fraction = quotaFraction(candidate);
          return fraction === null || fraction >= minimum;
        });
        step(matched ? "passed" : "failed", matched ? `Quota above ${Math.round(minimum * 100)}% is available.` : `No candidate has ${Math.round(minimum * 100)}% quota left.`);
        if (matched) plan.minQuotaFraction = minimum;
        branch = matched ? "true" : "false";
        break;
      }
      case "select-provider": {
        const ids = (config.providerIds as string[] | undefined) ?? [];
        const before = pool.length;
        pool = pool.filter((candidate) => ids.includes(candidate.providerId));
        plan.providers = ids;
        step(pool.length > 0 ? "passed" : "failed", `Kept ${pool.length} of ${before} candidate(s) on ${ids.join(", ") || "no provider"}.`);
        if (pool.length === 0) branch = "false";
        break;
      }
      case "select-account": {
        const ids = (config.accountIds as string[] | undefined) ?? [];
        const before = pool.length;
        pool = pool.filter((candidate) => ids.includes(candidate.accountId));
        plan.accountIds = ids;
        step(pool.length > 0 ? "passed" : "failed", `Kept ${pool.length} of ${before} candidate(s) on the chosen account(s).`);
        if (pool.length === 0) branch = "false";
        break;
      }
      case "select-model": {
        const mode = String(config.mode ?? "all");
        const before = pool.length;
        if (mode === "free") {
          pool = pool.filter((candidate) => isFreeEligible({ freeTier: candidate.freeTier ?? null, freeConfidence: freeCategory(candidate) }));
          plan.freeOnly = true;
        } else if (mode === "capability") {
          const required = ((config.capabilities as string[] | undefined) ?? []) as CapabilityKey[];
          if (required.length > 0) pool = pool.filter((candidate) => hasCapabilities(candidate, required));
        } else if (mode === "specific") {
          const models = (config.models as string[] | undefined) ?? [];
          pool = pool.filter((candidate) => models.includes(candidate.upstreamModel) || models.includes(candidate.model));
          plan.models = models;
        }
        step(pool.length > 0 ? "passed" : "failed", `Kept ${pool.length} of ${before} candidate(s) (${mode}).`);
        if (pool.length === 0) branch = "false";
        break;
      }
      case "model-group": {
        const models = (config.models as string[] | undefined) ?? [];
        const before = pool.length;
        pool = pool.filter((candidate) => models.includes(candidate.upstreamModel) || models.includes(candidate.model));
        plan.models = models;
        step(pool.length > 0 ? "passed" : "failed", `Kept ${pool.length} of ${before} candidate(s) from the model group.`);
        if (pool.length === 0) branch = "false";
        break;
      }
      case "strategy": {
        const strategy = String(config.strategy ?? "auto") as RoutingStrategy;
        plan.strategy = strategy;
        step("passed", `Strategy set to ${strategy}.`);
        break;
      }
      case "fallback":
      case "retry": {
        const attempts = typeof config.maxAttempts === "number" ? config.maxAttempts : 1;
        plan.maxAttempts = Math.max(plan.maxAttempts, attempts);
        step("passed", `Up to ${plan.maxAttempts} attempt(s) allowed.`);
        break;
      }
      case "cooldown": {
        const seconds = typeof config.seconds === "number" ? config.seconds : 30;
        plan.cooldownSeconds = seconds;
        step("passed", `Failed accounts rest for ${seconds}s.`);
        break;
      }
      case "exclude": {
        const providers = (config.providerIds as string[] | undefined) ?? [];
        const models = (config.models as string[] | undefined) ?? [];
        const before = pool.length;
        plan.excludeProviders.push(...providers);
        plan.excludeModels.push(...models);
        pool = applyWorkflowPlan({ ...emptyPlan(), excludeProviders: providers, excludeModels: models }, pool);
        step("passed", `Excluded ${providers.length} provider(s) and ${models.length} model(s); ${pool.length} of ${before} remain.`);
        break;
      }
      case "timeout": {
        const ms = typeof config.ms === "number" ? config.ms : 30_000;
        plan.timeoutMs = ms;
        step("passed", `Request timeout set to ${ms}ms (server ceilings still apply).`);
        break;
      }
      case "send":
      case "return": {
        pool = applyWorkflowPlan(plan, pool);
        step(pool.length > 0 ? "selected" : "failed", pool.length > 0 ? `${pool.length} candidate(s) ready for the gateway.` : "No candidate survived the filters.");
        if (pool.length === 0) {
          return {
            ok: false,
            pool,
            plan,
            trace,
            error: { message: "No eligible route remains after the workflow filters.", category: "no_route", nodeId: current.id },
          };
        }
        return { ok: true, pool, plan, trace };
      }
      case "error": {
        const message = typeof config.message === "string" && config.message.trim() ? config.message.trim() : "The workflow routed this request to its error output.";
        step("failed", message);
        return { ok: false, pool, plan, trace, error: { message, category: "workflow_error", nodeId: current.id } };
      }
    }

    const edges = outgoing(graph.edges, current.id);
    const wanted = branch ?? null;
    const edge = wanted
      ? edges.find((candidate) => (candidate.sourceHandle ?? "") === wanted)
      : edges[0];
    if (wanted && !edge) {
      return {
        ok: false,
        pool,
        plan,
        trace,
        error: {
          message: `${definition.label} took the ${wanted === "true" ? "Yes" : "No"} branch, but that branch has no connection.`,
          category: "dead_end",
          nodeId: current.id,
        },
      };
    }
    if (!edge) {
      return {
        ok: false,
        pool,
        plan,
        trace,
        error: { message: `${definition.label} has no outgoing connection.`, category: "dead_end", nodeId: current.id },
      };
    }
    nextHandle = edge.target;
    current = byId.get(nextHandle);
    if (!current) {
      return {
        ok: false,
        pool,
        plan,
        trace,
        error: { message: "A connection points at a node that no longer exists.", category: "invalid_graph" },
      };
    }
  }

  return { ok: false, pool, plan, trace, error: { message: "The workflow ended without an output.", category: "no_output" } };
}

/** Shape stored in routing_workflows.graph_json. */
export interface WorkflowDocument {
  schemaVersion: number;
  graph: WorkflowGraph;
}

export function parseWorkflowDocument(value: unknown): WorkflowDocument | null {
  const raw = typeof value === "string" ? safeJson(value) : value;
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const graph = workflowGraphSchema.safeParse(record.graph);
  if (!graph.success) return null;
  const schemaVersion = typeof record.schemaVersion === "number" ? record.schemaVersion : WORKFLOW_SCHEMA_VERSION;
  return { schemaVersion, graph: graph.data as WorkflowGraph };
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

export function requiredCapabilitiesFor(
  capabilities: Array<keyof ModelCapabilities>,
): CapabilityKey[] {
  return capabilities.filter((key): key is CapabilityKey => (CAPABILITY_KEYS as readonly string[]).includes(key));
}
