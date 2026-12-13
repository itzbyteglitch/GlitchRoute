import { describe, expect, it } from "vitest";
import { WORKFLOW_TEMPLATES, type WorkflowGraph } from "@glitchroute/core";
import { layoutGraph, layoutIsClean, findFreeSlot, NODE_WIDTH, type LayoutEdgeInput, type LayoutNodeInput } from "../apps/dashboard/src/lib/graph-layout";

function boxes(nodes: LayoutNodeInput[], edges: LayoutEdgeInput[]) {
  const { positions } = layoutGraph(nodes, edges, { margin: 32 });
  return nodes.map((node) => ({
    id: node.id,
    x: positions.get(node.id)!.x,
    y: positions.get(node.id)!.y,
    width: node.width ?? NODE_WIDTH,
    height: node.height ?? 96,
  }));
}

function overlaps(a: { x: number; y: number; width: number; height: number }, b: typeof a) {
  return !(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y);
}

const template = (id: string): WorkflowGraph => {
  const found = WORKFLOW_TEMPLATES.find((entry) => entry.id === id);
  if (!found) throw new Error(`missing template ${id}`);
  return found.graph;
};

const asNodes = (graph: WorkflowGraph): LayoutNodeInput[] =>
  graph.nodes.map((node) => ({ id: node.id, summary: node.id, note: null }));
const asEdges = (graph: WorkflowGraph): LayoutEdgeInput[] =>
  graph.edges.map((edge) => ({ source: edge.source, target: edge.target, sourceHandle: edge.sourceHandle, label: edge.label }));

describe("layoutGraph", () => {
  it("never overlaps two cards in any shipped template", () => {
    for (const entry of WORKFLOW_TEMPLATES) {
      const laid = boxes(asNodes(entry.graph), asEdges(entry.graph));
      for (let i = 0; i < laid.length; i += 1) {
        for (let j = i + 1; j < laid.length; j += 1) {
          expect(overlaps(laid[i]!, laid[j]!), `${entry.id}: ${laid[i]!.id} overlaps ${laid[j]!.id}`).toBe(false);
        }
      }
    }
  });

  it("holds the happy path on one straight line", () => {
    const graph = template("free-router");
    const laid = new Map(boxes(asNodes(graph), asEdges(graph)).map((box) => [box.id, box]));
    const spine = ["start", "context", "free", "select", "health", "strategy", "send"];
    const rows = new Set(spine.map((id) => laid.get(id)!.y));
    expect(rows.size, `spine rows: ${[...rows].join(",")}`).toBe(1);
  });

  it("stacks a branch target below the card it leaves from", () => {
    const graph = template("free-router");
    const laid = new Map(boxes(asNodes(graph), asEdges(graph)).map((box) => [box.id, box]));
    expect(laid.get("error")!.y).toBeGreaterThan(laid.get("free")!.y);
    expect(laid.get("no-account")!.y).toBeGreaterThan(laid.get("health")!.y);
  });

  it("puts every rank on the same column", () => {
    const graph = template("coding-router");
    const laid = boxes(asNodes(graph), asEdges(graph));
    const byColumn = new Map<number, Set<number>>();
    for (const box of laid) byColumn.set(box.x, (byColumn.get(box.x) ?? new Set()).add(box.y));
    const columns = [...byColumn.keys()].sort((a, b) => a - b);
    for (let i = 1; i < columns.length; i += 1) {
      expect(columns[i]! - columns[i - 1]!).toBe(columns[1]! - columns[0]!);
    }
  });

  it("is deterministic", () => {
    const graph = template("high-availability");
    const first = layoutGraph(asNodes(graph), asEdges(graph));
    const second = layoutGraph(asNodes(graph), asEdges(graph));
    expect([...second.positions.entries()]).toEqual([...first.positions.entries()]);
  });

  it("terminates on a retry loop", () => {
    const nodes: LayoutNodeInput[] = ["start", "strategy", "send", "retry"].map((id) => ({ id, summary: id }));
    const edges: LayoutEdgeInput[] = [
      { source: "start", target: "strategy" },
      { source: "strategy", target: "send" },
      { source: "send", target: "retry" },
      { source: "retry", target: "strategy" },
    ];
    const laid = boxes(nodes, edges);
    expect(laid).toHaveLength(4);
    for (let i = 0; i < laid.length; i += 1) {
      for (let j = i + 1; j < laid.length; j += 1) expect(overlaps(laid[i]!, laid[j]!)).toBe(false);
    }
  });

  it("stacks unconnected cards in the start column without overlap", () => {
    const nodes: LayoutNodeInput[] = ["a", "b", "c"].map((id) => ({ id, summary: id }));
    const laid = boxes(nodes, []);
    expect(new Set(laid.map((box) => box.x)).size).toBe(1);
    for (let i = 0; i < laid.length; i += 1) {
      for (let j = i + 1; j < laid.length; j += 1) expect(overlaps(laid[i]!, laid[j]!)).toBe(false);
    }
  });

  it("uses measured sizes when React Flow has them", () => {
    const nodes: LayoutNodeInput[] = [
      { id: "a", width: 232, height: 120 },
      { id: "b", width: 232, height: 80 },
      { id: "c", width: 232, height: 80 },
    ];
    const edges: LayoutEdgeInput[] = [
      { source: "a", target: "b" },
      { source: "a", target: "c", sourceHandle: "false" },
    ];
    const laid = new Map(boxes(nodes, edges).map((box) => [box.id, box]));
    expect(laid.get("b")!.y + 80).toBeLessThanOrEqual(laid.get("c")!.y);
  });
});

describe("layoutIsClean", () => {
  it("reports a tidy graph as clean", () => {
    const graph = template("fastest");
    const nodes = graph.nodes.map((node) => ({ id: node.id, summary: node.id, position: node.position }));
    expect(layoutIsClean(nodes)).toBe(true);
  });

  it("catches stacked cards", () => {
    expect(
      layoutIsClean([
        { id: "a", position: { x: 0, y: 0 }, width: 232, height: 90 },
        { id: "b", position: { x: 40, y: 20 }, width: 232, height: 90 },
      ]),
    ).toBe(false);
  });
});

describe("findFreeSlot", () => {
  it("moves a drop off an occupied card", () => {
    const taken = [{ position: { x: 0, y: 0 }, width: 232, height: 90 }];
    const slot = findFreeSlot(taken, { x: 10, y: 10 });
    expect(slot.x).toBeGreaterThan(232);
    expect(slot.y).toBe(10);
  });
});
