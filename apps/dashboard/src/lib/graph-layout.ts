/**
 * Layered left-to-right layout for routing graphs.
 *
 * Dagre alone is not enough here: it assigns each rank's vertical positions independently, so a
 * single tall error card wedges the main chain downward rank by rank and the spine stops reading as
 * a straight line. This module keeps the parts that matter (longest-path ranking, median crossing
 * reduction) and replaces the coordinate assignment with one that anchors the happy path and pushes
 * branches below it.
 */

/** Every route card is a fixed-width box; its height follows the text it holds. */
export const NODE_WIDTH = 232;
export const NODE_MIN_HEIGHT = 68;

const SUMMARY_CHARS_PER_LINE = 34;
const SUMMARY_LINE_HEIGHT = 15;
const NOTE_LINE_HEIGHT = 14;
const CARD_CHROME = 49;

export interface LayoutNodeInput {
  id: string;
  /** Measured width, when React Flow has already rendered the card. */
  width?: number | null;
  /** Measured height, when React Flow has already rendered the card. */
  height?: number | null;
  summary?: string | null;
  note?: string | null;
}

export interface LayoutEdgeInput {
  source: string;
  target: string;
  sourceHandle?: string | null;
  label?: string | null;
}

export interface LayoutOptions {
  /** Vertical gap between cards that share a rank. */
  nodesep?: number;
  /** Horizontal gap between ranks, before edge labels widen it. */
  ranksep?: number;
  margin?: number;
  nodeWidth?: number;
}

export interface LayoutResult {
  positions: Map<string, { x: number; y: number }>;
  width: number;
  height: number;
}

function lineCount(text: string | null | undefined, perLine: number): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / perLine));
}

/**
 * Height of a card before it has been rendered, from the text it will hold. Only used for the
 * first pass; the measured pass replaces it with the real box.
 */
export function estimateNodeHeight(node: Pick<LayoutNodeInput, "summary" | "note">): number {
  const height =
    CARD_CHROME +
    lineCount(node.summary, SUMMARY_CHARS_PER_LINE) * SUMMARY_LINE_HEIGHT +
    lineCount(node.note, SUMMARY_CHARS_PER_LINE) * NOTE_LINE_HEIGHT;
  return Math.max(NODE_MIN_HEIGHT, Math.round(height));
}

function sizeOf(node: LayoutNodeInput, nodeWidth: number): { width: number; height: number } {
  return {
    width: node.width ?? nodeWidth,
    height: node.height ?? estimateNodeHeight(node),
  };
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Adjacency {
  successors: Map<string, string[]>;
  predecessors: Map<string, string[]>;
}

function buildAdjacency(nodes: LayoutNodeInput[], edges: LayoutEdgeInput[]): Adjacency {
  const known = new Set(nodes.map((node) => node.id));
  const successors = new Map<string, string[]>();
  const predecessors = new Map<string, string[]>();
  for (const node of nodes) {
    successors.set(node.id, []);
    predecessors.set(node.id, []);
  }
  const seen = new Set<string>();
  for (const edge of edges) {
    if (!known.has(edge.source) || !known.has(edge.target) || edge.source === edge.target) continue;
    const key = `${edge.source}\u0000${edge.target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    successors.get(edge.source)!.push(edge.target);
    predecessors.get(edge.target)!.push(edge.source);
  }
  for (const list of successors.values()) list.sort(byId);
  for (const list of predecessors.values()) list.sort(byId);
  return { successors, predecessors };
}

/** Edges that close a cycle are ignored for ranking but still drawn by the canvas. */
function backEdges(nodes: LayoutNodeInput[], { successors, predecessors }: Adjacency): Set<string> {
  const back = new Set<string>();
  const state = new Map<string, 0 | 1 | 2>();
  for (const node of nodes) state.set(node.id, 0);
  const roots = nodes
    .map((node) => node.id)
    .filter((id) => (predecessors.get(id) ?? []).length === 0)
    .sort(byId);
  const starts = [...roots, ...nodes.map((node) => node.id).sort(byId)];

  for (const start of starts) {
    if (state.get(start) !== 0) continue;
    const stack: Array<{ id: string; index: number }> = [{ id: start, index: 0 }];
    state.set(start, 1);
    while (stack.length > 0) {
      const frame = stack[stack.length - 1]!;
      const children = successors.get(frame.id) ?? [];
      if (frame.index >= children.length) {
        state.set(frame.id, 2);
        stack.pop();
        continue;
      }
      const child = children[frame.index]!;
      frame.index += 1;
      const childState = state.get(child) ?? 0;
      if (childState === 1) back.add(`${frame.id}\u0000${child}`);
      else if (childState === 0) {
        state.set(child, 1);
        stack.push({ id: child, index: 0 });
      }
    }
  }
  return back;
}

function assignRanks(nodes: LayoutNodeInput[], adjacency: Adjacency, back: Set<string>): Map<string, number> {
  const indegree = new Map<string, number>();
  for (const node of nodes) indegree.set(node.id, 0);
  for (const [source, targets] of adjacency.successors) {
    for (const target of targets) {
      if (back.has(`${source}\u0000${target}`)) continue;
      indegree.set(target, (indegree.get(target) ?? 0) + 1);
    }
  }
  const ranks = new Map<string, number>();
  for (const node of nodes) ranks.set(node.id, 0);
  const queue = nodes
    .map((node) => node.id)
    .filter((id) => (indegree.get(id) ?? 0) === 0)
    .sort(byId);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const target of adjacency.successors.get(id) ?? []) {
      if (back.has(`${id}\u0000${target}`)) continue;
      ranks.set(target, Math.max(ranks.get(target) ?? 0, (ranks.get(id) ?? 0) + 1));
      const remaining = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, remaining);
      if (remaining === 0) queue.push(target);
    }
  }
  return ranks;
}

/**
 * The happy path: everything reachable from a root without taking a "No" branch. Those cards are
 * pinned to the top of their rank so the branch targets stack underneath instead of crossing over.
 */
function primaryPath(nodes: LayoutNodeInput[], adjacency: Adjacency, edges: LayoutEdgeInput[]): Set<string> {
  const offPath = new Set<string>();
  for (const edge of edges) if (edge.sourceHandle === "false") offPath.add(`${edge.source}\u0000${edge.target}`);
  const roots = nodes
    .map((node) => node.id)
    .filter((id) => (adjacency.predecessors.get(id) ?? []).length === 0)
    .sort(byId);
  const primary = new Set<string>();
  const queue = [...roots];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (primary.has(id)) continue;
    primary.add(id);
    for (const target of adjacency.successors.get(id) ?? []) {
      if (offPath.has(`${id}\u0000${target}`)) continue;
      if (!primary.has(target)) queue.push(target);
    }
  }
  return primary;
}

function median(values: number[]): number {
  if (values.length === 0) return -1;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function countCrossings(layers: string[][], adjacency: Adjacency): number {
  const index = new Map<string, number>();
  for (const layer of layers) layer.forEach((id, position) => index.set(id, position));
  let crossings = 0;
  for (let rank = 0; rank < layers.length - 1; rank += 1) {
    const lower = layers[rank + 1]!;
    const pairs: Array<[number, number]> = [];
    for (const id of layers[rank]!) {
      for (const target of adjacency.successors.get(id) ?? []) {
        if (!lower.includes(target)) continue;
        pairs.push([index.get(id)!, index.get(target)!]);
      }
    }
    for (let i = 0; i < pairs.length; i += 1) {
      for (let j = i + 1; j < pairs.length; j += 1) {
        const [a1, b1] = pairs[i]!;
        const [a2, b2] = pairs[j]!;
        if ((a1 - a2) * (b1 - b2) < 0) crossings += 1;
      }
    }
  }
  return crossings;
}

/** Median heuristic: alternate sweeps, keep whichever ordering produced the fewest crossings. */
function orderLayers(layers: string[][], adjacency: Adjacency, primary: Set<string>): string[][] {
  const pinPrimary = (layer: string[]) => {
    const decorated = layer.map((id, current) => ({ id, current, primary: primary.has(id) ? 0 : 1 }));
    decorated.sort((a, b) => a.primary - b.primary || a.current - b.current);
    return decorated.map((entry) => entry.id);
  };

  let best = layers.map(pinPrimary);
  let bestCrossings = countCrossings(best, adjacency);
  const working = layers.map((layer) => [...layer]);

  for (let sweep = 0; sweep < 6 && bestCrossings > 0; sweep += 1) {
    const downward = sweep % 2 === 0;
    const ranks = [...Array(working.length).keys()];
    if (!downward) ranks.reverse();
    for (const rank of ranks) {
      if (downward ? rank === 0 : rank === working.length - 1) continue;
      const neighbours = downward ? adjacency.predecessors : adjacency.successors;
      const position = new Map<string, number>();
      working[downward ? rank - 1 : rank + 1]!.forEach((id, index) => position.set(id, index));
      const layer = working[rank]!;
      const decorated = layer.map((id, current) => {
        const values = (neighbours.get(id) ?? [])
          .map((other) => position.get(other))
          .filter((value): value is number => value !== undefined);
        return { id, current, key: values.length > 0 ? median(values) : current };
      });
      decorated.sort((a, b) => a.key - b.key || a.current - b.current);
      working[rank] = pinPrimary(decorated.map((entry) => entry.id));
    }
    const crossings = countCrossings(working, adjacency);
    if (crossings < bestCrossings) {
      bestCrossings = crossings;
      best = working.map((layer) => [...layer]);
    }
  }
  return best;
}

/**
 * Layered left-to-right layout: ranks follow execution order, the happy path holds a straight
 * line, and branch targets stack beneath it so a "No" edge never cuts through the spine.
 */
export function layoutGraph(
  nodes: LayoutNodeInput[],
  edges: LayoutEdgeInput[],
  options: LayoutOptions = {},
): LayoutResult {
  const nodeWidth = options.nodeWidth ?? NODE_WIDTH;
  const nodesep = options.nodesep ?? 38;
  const ranksep = options.ranksep ?? 76;
  const margin = options.margin ?? 0;
  const positions = new Map<string, { x: number; y: number }>();
  if (nodes.length === 0) return { positions, width: 0, height: 0 };

  const sizes = new Map<string, { width: number; height: number }>();
  for (const node of nodes) sizes.set(node.id, sizeOf(node, nodeWidth));

  if (nodes.length === 1) {
    const only = nodes[0]!;
    const size = sizes.get(only.id)!;
    positions.set(only.id, { x: margin, y: margin });
    return { positions, width: size.width + margin * 2, height: size.height + margin * 2 };
  }

  const adjacency = buildAdjacency(nodes, edges);
  const back = backEdges(nodes, adjacency);
  const ranks = assignRanks(nodes, adjacency, back);
  const primary = primaryPath(nodes, adjacency, edges);

  const rankCount = Math.max(...nodes.map((node) => ranks.get(node.id) ?? 0)) + 1;
  const initial: string[][] = Array.from({ length: rankCount }, () => []);
  for (const node of [...nodes].sort((a, b) => byId(a.id, b.id))) {
    initial[ranks.get(node.id) ?? 0]!.push(node.id);
  }
  const layers = orderLayers(initial, adjacency, primary);

  // Vertical placement: the happy path keeps the centre of its predecessor, branches are pushed
  // down as far as they need to go. Packing in layer order (primary first) keeps the spine straight.
  const centres = new Map<string, number>();
  for (const layer of layers) {
    let previousBottom = Number.NEGATIVE_INFINITY;
    for (const id of layer) {
      const height = sizes.get(id)!.height;
      const incoming = (adjacency.predecessors.get(id) ?? [])
        .map((source) => centres.get(source))
        .filter((value): value is number => value !== undefined);
      const desired = incoming.length > 0 ? median(incoming) : 0;
      const centre = Math.max(desired, previousBottom + nodesep + height / 2);
      centres.set(id, centre);
      previousBottom = centre + height / 2;
    }
  }

  // Horizontal placement: one uniform step per rank, wide enough for the widest card and label.
  const widest = Math.max(...[...sizes.values()].map((size) => size.width));
  const widestLabel = edges.reduce((max, edge) => Math.max(max, edge.label ? edge.label.length * 6.4 + 14 : 0), 0);
  const step = widest + Math.max(ranksep, widestLabel + 18);

  const top = Math.min(...nodes.map((node) => centres.get(node.id)! - sizes.get(node.id)!.height / 2));
  let width = 0;
  let height = 0;
  layers.forEach((layer, rank) => {
    for (const id of layer) {
      const size = sizes.get(id)!;
      const x = margin + rank * step;
      const y = margin + (centres.get(id)! - size.height / 2) - top;
      positions.set(id, { x: Math.round(x), y: Math.round(y) });
      width = Math.max(width, x + size.width);
      height = Math.max(height, y + size.height);
    }
  });

  return { positions, width: width + margin, height: height + margin };
}

function overlaps(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
  gap: number,
): boolean {
  return !(
    a.x + a.width + gap <= b.x ||
    b.x + b.width + gap <= a.x ||
    a.y + a.height + gap <= b.y ||
    b.y + b.height + gap <= a.y
  );
}

/**
 * True when nothing on the canvas collides. A stored graph that fails this has drifted (hand-edited
 * JSON, an older template with tighter spacing, a paste), so the editor lays it out again on open.
 */
export function layoutIsClean(nodes: Array<LayoutNodeInput & { position: { x: number; y: number } }>, gap = 8): boolean {
  const boxes = nodes.map((node) => ({ ...node.position, ...sizeOf(node, NODE_WIDTH) }));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      if (overlaps(boxes[i]!, boxes[j]!, gap)) return false;
    }
  }
  return true;
}

/** Nearest free slot at or right of `desired`, so dropping a node never stacks cards. */
export function findFreeSlot(
  existing: Array<{ position: { x: number; y: number }; width?: number | null; height?: number | null }>,
  desired: { x: number; y: number },
  width = NODE_WIDTH,
  height = NODE_MIN_HEIGHT,
): { x: number; y: number } {
  const boxes = existing.map((node) => ({
    x: node.position.x,
    y: node.position.y,
    width: node.width ?? NODE_WIDTH,
    height: node.height ?? NODE_MIN_HEIGHT,
  }));
  let candidate = { x: Math.round(desired.x), y: Math.round(desired.y) };
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const box = { ...candidate, width, height };
    if (!boxes.some((other) => overlaps(box, other, 14))) return candidate;
    candidate = { x: candidate.x + width + 48, y: candidate.y };
  }
  return candidate;
}
