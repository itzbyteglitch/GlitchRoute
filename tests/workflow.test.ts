import { describe, expect, it } from "vitest";
import { WORKFLOW_TEMPLATES, applyWorkflowPlan, interpretWorkflow, validateWorkflowGraph, type WorkflowGraph } from "@glitchroute/core";
import type { Candidate } from "@glitchroute/shared";

const caps = {
  chat: true,
  streaming: true,
  tools: false,
  structuredOutput: false,
  vision: false,
  audioInput: false,
  audioOutput: false,
  embeddings: false,
  imageGeneration: false,
};

function candidate(overrides: Partial<Candidate> = {}): Candidate {
  return {
    providerId: "pollinations",
    providerName: "Pollinations",
    accountId: "acc-free",
    model: "auto",
    upstreamModel: "openai-fast",
    protocol: "openai",
    baseUrl: "https://text.pollinations.ai/openai",
    priority: 100,
    weight: 1,
    capabilities: caps,
    contextTokens: 8192,
    inputCostPerMTok: 0,
    outputCostPerMTok: 0,
    healthy: true,
    freeTier: true,
    freeConfidence: "provider",
    ...overrides,
  };
}

const paid = candidate({
  providerId: "openai",
  providerName: "OpenAI",
  accountId: "acc-paid",
  upstreamModel: "gpt-4o-mini",
  freeTier: false,
  freeConfidence: "verified",
  inputCostPerMTok: 0.15,
  outputCostPerMTok: 0.6,
});

const maybeFree = candidate({
  providerId: "mystery",
  providerName: "Mystery",
  accountId: "acc-maybe",
  upstreamModel: "mystery:free",
  freeTier: true,
  freeConfidence: "inferred",
});

describe("workflow graph validation", () => {
  it("accepts every shipped template", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const result = validateWorkflowGraph(template.graph);
      expect(result.issues.filter((issue) => issue.severity === "error"), template.id).toEqual([]);
      expect(result.ok, template.id).toBe(true);
    }
  });

  it("rejects a graph without a Start node", () => {
    const graph: WorkflowGraph = { nodes: [], edges: [] };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
  });

  it("rejects two Start nodes", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "a", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        { id: "b", type: "routeNode", position: { x: 1, y: 0 }, data: { kind: "start", config: {} } },
      ],
      edges: [],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Only one Start"))).toBe(true);
  });

  it("rejects cycles instead of executing them", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        { id: "ctx", type: "routeNode", position: { x: 1, y: 0 }, data: { kind: "context", config: {} } },
        { id: "send", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "send", config: {} } },
      ],
      edges: [
        { id: "e1", source: "start", target: "ctx" },
        { id: "e2", source: "ctx", target: "start" },
        { id: "e3", source: "ctx", target: "send" },
      ],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Loops are not supported"))).toBe(true);
  });

  it("rejects a branch node that is missing its No connection", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        {
          id: "free",
          type: "routeNode",
          position: { x: 1, y: 0 },
          data: { kind: "free-eligibility", config: { categories: ["verified"] } },
        },
        { id: "send", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "send", config: {} } },
      ],
      edges: [
        { id: "e1", source: "start", target: "free" },
        { id: "e2", source: "free", target: "send", sourceHandle: "true" },
      ],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Yes and a No"))).toBe(true);
  });

  it("rejects unknown node types", () => {
    const graph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        { id: "bad", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "exfiltrate", config: {} } },
      ],
      edges: [],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("does not recognise"))).toBe(true);
  });

  it("rejects invalid node configuration", () => {
    const graph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        {
          id: "free",
          type: "routeNode",
          position: { x: 3, y: 0 },
          data: { kind: "free-eligibility", config: { categories: ["trust-me"] } },
        },
      ],
      edges: [],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.message.includes("Free eligibility"))).toBe(true);
  });

  it("warns about an unreachable node", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        { id: "send", type: "routeNode", position: { x: 1, y: 0 }, data: { kind: "send", config: {} } },
        { id: "orphan", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "strategy", config: { strategy: "auto" } } },
      ],
      edges: [{ id: "e1", source: "start", target: "send" }],
    };
    const result = validateWorkflowGraph(graph);
    expect(result.ok).toBe(true);
    expect(result.issues.some((issue) => issue.message.includes("unreachable"))).toBe(true);
  });
});

describe("workflow interpreter", () => {
  const freeTemplate = WORKFLOW_TEMPLATES.find((template) => template.id === "free-router")!;

  it("selects the free candidate and records each step", () => {
    const result = interpretWorkflow(freeTemplate.graph, {
      requestedModel: "free",
      candidates: [paid, candidate()],
    });
    expect(result.ok).toBe(true);
    expect(result.pool).toHaveLength(1);
    expect(result.pool[0]!.providerId).toBe("pollinations");
    expect(result.plan.freeOnly).toBe(true);
    expect(result.trace.map((step) => step.kind)).toContain("free-eligibility");
    expect(result.trace.at(-1)!.status).toBe("selected");
  });

  it("never silently falls back to a paid model when no free model exists", () => {
    const result = interpretWorkflow(freeTemplate.graph, {
      requestedModel: "free",
      candidates: [paid, maybeFree],
    });
    expect(result.ok).toBe(false);
    expect(result.trace.at(-1)!.kind).toBe("error");
    expect(result.error?.category).toBe("workflow_error");
    expect(result.error?.message).toContain("confirmed free eligibility");
  });

  it("does not count an inferred free model as confirmed", () => {
    const result = interpretWorkflow(freeTemplate.graph, {
      requestedModel: "free",
      candidates: [maybeFree],
    });
    expect(result.ok).toBe(false);
  });

  it("enforces account health", () => {
    const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === "high-availability")!;
    const unhealthy = candidate({ healthy: false });
    const result = interpretWorkflow(template.graph, {
      requestedModel: "auto",
      candidates: [unhealthy],
    });
    expect(result.ok).toBe(false);
    expect(result.error?.category).toBe("workflow_error");
  });

  it("applies the fallback attempt budget from the graph", () => {
    const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === "high-availability")!;
    const result = interpretWorkflow(template.graph, {
      requestedModel: "auto",
      candidates: [candidate()],
    });
    expect(result.ok).toBe(true);
    expect(result.plan.maxAttempts).toBe(3);
    expect(result.plan.cooldownSeconds).toBe(30);
  });

  it("requires capabilities for the coding template", () => {
    const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === "coding-router")!;
    const noTools = interpretWorkflow(template.graph, { requestedModel: "coding", candidates: [candidate()] });
    expect(noTools.ok).toBe(false);

    const withTools = interpretWorkflow(template.graph, {
      requestedModel: "coding",
      candidates: [candidate({ capabilities: { ...caps, tools: true, structuredOutput: true } })],
    });
    expect(withTools.ok).toBe(true);
  });

  it("excludes providers and models", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        {
          id: "exclude",
          type: "routeNode",
          position: { x: 1, y: 0 },
          data: { kind: "exclude", config: { providerIds: ["openai"] } },
        },
        { id: "send", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "send", config: {} } },
      ],
      edges: [
        { id: "e1", source: "start", target: "exclude" },
        { id: "e2", source: "exclude", target: "send" },
      ],
    };
    const result = interpretWorkflow(graph, { requestedModel: "auto", candidates: [paid, candidate()] });
    expect(result.ok).toBe(true);
    expect(result.pool.every((entry) => entry.providerId !== "openai")).toBe(true);
  });

  it("fails cleanly when a filter empties the pool on a branch with no connection", () => {
    const graph: WorkflowGraph = {
      nodes: [
        { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
        {
          id: "provider",
          type: "routeNode",
          position: { x: 1, y: 0 },
          data: { kind: "select-provider", config: { providerIds: ["does-not-exist"] } },
        },
        { id: "send", type: "routeNode", position: { x: 2, y: 0 }, data: { kind: "send", config: {} } },
      ],
      edges: [
        { id: "e1", source: "start", target: "provider" },
        { id: "e2", source: "provider", target: "send" },
      ],
    };
    const result = interpretWorkflow(graph, { requestedModel: "auto", candidates: [candidate()] });
    expect(result.ok).toBe(false);
    expect(result.error?.category).toBe("dead_end");
  });
});

describe("applyWorkflowPlan", () => {
  const base = {
    freeOnly: false,
    freeCategories: [],
    providers: [],
    models: [],
    accountIds: [],
    requireHealthy: false,
    excludeProviders: [],
    excludeModels: [],
    maxAttempts: 1,
  };

  it("drops cooling accounts and unhealthy candidates when asked", () => {
    const pool = [candidate(), candidate({ accountId: "acc2", healthy: false })];
    const filtered = applyWorkflowPlan({ ...base, requireHealthy: true }, pool);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.accountId).toBe("acc-free");
  });

  it("honours a minimum quota fraction", () => {
    const pool = [candidate({ quotaTotal: 100, quotaUsed: 99 }), candidate({ accountId: "b", quotaTotal: 100, quotaUsed: 10 })];
    const filtered = applyWorkflowPlan({ ...base, minQuotaFraction: 0.2 }, pool);
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.accountId).toBe("b");
  });
});
