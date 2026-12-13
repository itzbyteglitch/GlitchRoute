import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  BackgroundVariant,
  Controls,
  MarkerType,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  useNodesInitialized,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChangeset,
  type NodeChangeset,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import {
  ChevronDown,
  Copy,
  Download,
  FlaskConical,
  Layers,
  LoaderCircle,
  Maximize2,
  Minus,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  Redo2,
  Save,
  Search,
  Trash2,
  TriangleAlert,
  Undo2,
  Upload,
  Workflow,
} from "lucide-react";
import {
  NODE_DEFINITIONS,
  validateWorkflowGraph,
  type NodeKind,
  type ValidationIssue,
  type WorkflowGraph,
} from "@glitchroute/core";
import { ApiError, api, timeAgo } from "../api";
import { findFreeSlot, layoutGraph, layoutIsClean, NODE_WIDTH, type LayoutNodeInput } from "../lib/graph-layout";
import { Popover } from "../overlay";
import { Badge, Button, Field, Modal, Spinner, useToast } from "../ui";
import { RouteNodeCard, nodeSummary, type RouteFlowNode } from "./routing-node";
import {
  CAPABILITY_OPTIONS,
  DEFAULT_CONFIG,
  FREE_CATEGORY_OPTIONS,
  NODE_FIELDS,
  STRATEGY_OPTIONS,
  type FieldSpec,
} from "./routing-fields";
import AdvancedRouting from "./RoutingLegacy";

interface WorkflowView {
  id: string;
  name: string;
  description: string | null;
  status: "draft" | "active" | "disabled";
  isDefault: boolean;
  schemaVersion: number;
  version: number;
  createdAt: string;
  updatedAt: string;
  lastTestedAt: string | null;
  lastTestStatus: string | null;
  graph: WorkflowGraph;
  aliases: string[];
}

interface TemplateSummary {
  id: string;
  name: string;
  summary: string;
  aliases: string[];
  nodeCount: number;
}

interface ProviderRow {
  id: string;
  name: string;
  catalogId: string;
}

interface AccountRow {
  id: string;
  label: string;
  providerId: string;
}

interface ModelRow {
  id: string;
  providerId: string;
  modelId: string;
}

interface TestStep {
  nodeId: string;
  kind: NodeKind;
  status: "passed" | "failed" | "skipped" | "selected";
  detail: string;
}

interface TestResult {
  ok: boolean;
  dryRun: boolean;
  consumesQuota: boolean;
  requestedModel: string;
  durationMs: number;
  steps: TestStep[];
  plan: Record<string, unknown>;
  candidates: number;
  selection: { provider: string | null; account: string | null; model: string | null; reason: string };
  error: { message: string; category: string; nodeId?: string } | null;
  live: { status: number; body: string } | null;
}

const nodeTypes = { routeNode: RouteNodeCard };

const toFlowNodes = (graph: WorkflowGraph): RouteFlowNode[] =>
  graph.nodes.map((node) => ({
    id: node.id,
    type: "routeNode" as const,
    position: node.position,
    data: { kind: node.data.kind, config: node.data.config ?? {}, label: node.data.title },
  }));

const toFlowEdges = (graph: WorkflowGraph): Edge[] =>
  graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    label: edge.label ?? (edge.sourceHandle === "true" ? "Yes" : edge.sourceHandle === "false" ? "No" : undefined),
  }));

const toGraph = (nodes: RouteFlowNode[], edges: Edge[], layout: "auto" | "manual"): WorkflowGraph => ({
  layout,
  nodes: nodes.map((node) => ({
    id: node.id,
    type: "routeNode" as const,
    position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    data: { kind: node.data.kind, title: node.data.label, config: node.data.config ?? {} },
  })),
  edges: edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? null,
    ...(typeof edge.label === "string" ? { label: edge.label } : {}),
  })),
});

/** What the layout engine needs to know about a card, measured when React Flow has it. */
const layoutInput = (node: RouteFlowNode): LayoutNodeInput => ({
  id: node.id,
  width: node.measured?.width ?? NODE_WIDTH,
  height: node.measured?.height ?? null,
  summary: nodeSummary(node.data),
  note: node.data.note ?? null,
});

const layoutEdges = (edges: Edge[]) =>
  edges.map((edge) => ({
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? null,
    label: typeof edge.label === "string" ? edge.label : null,
  }));

/** Rewrites positions only; ids, data and edges are untouched, so this is safe to run on load. */
const withLayout = (nodes: RouteFlowNode[], edges: Edge[]): RouteFlowNode[] => {
  const { positions } = layoutGraph(nodes.map(layoutInput), layoutEdges(edges), { margin: 32 });
  return nodes.map((node) => {
    const position = positions.get(node.id);
    return position ? { ...node, position } : node;
  });
};

/** Breathing room around the graph, in canvas pixels, when it is fitted to the viewport. */
const FIT_PADDING = 28;
const FIT_MIN_ZOOM = 0.42;
const FIT_MAX_ZOOM = 1;

/** Orthogonal routing: right angles with softened corners read better than a field of S-curves. */
const routeEdge = (edge: Edge): Edge => ({
  ...edge,
  type: "smoothstep",
  pathOptions: { borderRadius: 10, offset: 18 },
} as Edge);

const newId = (prefix: string) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`;

export default function Routing() {
  const [tab, setTab] = useState<"workflows" | "advanced">("workflows");
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Routing</h1>
          <p>Draw the route, test it against the real catalogue, then let an alias answer requests with it.</p>
        </div>
        <div className="tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "workflows"}
            className="tab"
            onClick={() => setTab("workflows")}
          >
            Workflows
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "advanced"}
            className="tab"
            onClick={() => setTab("advanced")}
          >
            Policies &amp; preview
          </button>
        </div>
      </div>
      {tab === "workflows" ? (
        <ReactFlowProvider>
          <WorkflowStudio />
        </ReactFlowProvider>
      ) : (
        <AdvancedRouting />
      )}
    </div>
  );
}

function WorkflowStudio() {
  const toast = useToast();
  const { zoomIn, zoomOut, setCenter, setViewport } = useReactFlow();
  const [workflows, setWorkflows] = useState<WorkflowView[]>([]);
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [aliasOwners, setAliasOwners] = useState<Record<string, string>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [nodes, setNodes] = useState<RouteFlowNode[]>([]);
  const [edges, setEdges] = useState<Edge[]>([]);
  const [version, setVersion] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  // The graph gets the full width until a card is selected; the inspector opens on demand.
  const [showConfig, setShowConfig] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [result, setResult] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const [testModel, setTestModel] = useState("auto");
  const [sendReal, setSendReal] = useState(false);
  const [providers, setProviders] = useState<ProviderRow[]>([]);
  const [accounts, setAccounts] = useState<AccountRow[]>([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [creating, setCreating] = useState(false);
  const [importPreview, setImportPreview] = useState<{
    name: string;
    graph: WorkflowGraph;
    issues: ValidationIssue[];
  } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [historyVersion, setHistoryVersion] = useState(0);
  const history = useRef<Array<{ nodes: RouteFlowNode[]; edges: Edge[] }>>([]);
  const future = useRef<Array<{ nodes: RouteFlowNode[]; edges: Edge[] }>>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);
  const moreButton = useRef<HTMLButtonElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  /** Set on open: re-run the layout with real card sizes once React Flow has measured them. */
  const pendingFit = useRef(false);
  const [layoutMode, setLayoutMode] = useState<"auto" | "manual">("auto");
  const nodesInitialized = useNodesInitialized();

  const selected = workflows.find((entry) => entry.id === selectedId) ?? null;
  const renderedEdges = useMemo(() => edges.map(routeEdge), [edges]);
  const activeNode = nodes.find((node) => node.id === selectedNodeId) ?? null;

  const load = useCallback(async () => {
    try {
      const [workflowResult, providerResult, modelResult] = await Promise.all([
        api.get<{ workflows: WorkflowView[]; templates: TemplateSummary[]; aliasOwners: Record<string, string> }>(
          "/admin/api/workflows",
        ),
        // Accounts are nested under their provider: there is no standalone account list.
        api.get<{ providers: Array<{ id: string; name: string; catalogId: string; accounts: AccountRow[] }> }>(
          "/admin/api/providers",
        ),
        api.get<{ models: ModelRow[] }>("/admin/api/models"),
      ]);
      setWorkflows(workflowResult.workflows);
      setTemplates(workflowResult.templates);
      setAliasOwners(workflowResult.aliasOwners ?? {});
      setProviders(providerResult.providers.map((row) => ({ id: row.id, name: row.name, catalogId: row.catalogId })));
      setAccounts(providerResult.providers.flatMap((row) => row.accounts ?? []));
      setModels(modelResult.models ?? []);
      setSelectedId((current) => current ?? workflowResult.workflows[0]?.id ?? null);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not load workflows", "bad");
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const nodesRef = useRef(nodes);
  nodesRef.current = nodes;
  const canvasRef = useRef<HTMLDivElement | null>(null);

  /**
   * Fit and centre by hand rather than with fitView: the canvas box changes when the inspector
   * opens, and fitView centres against whatever size it last measured. Working from the node boxes
   * makes the padding, the centring and the zoom floor exact and repeatable.
   */
  const refit = useCallback(
    (duration = 240) => {
      const list = nodesRef.current;
      const canvas = canvasRef.current;
      if (list.length === 0 || !canvas) return;
      const canvasWidth = canvas.clientWidth;
      const canvasHeight = canvas.clientHeight;
      if (canvasWidth <= 0 || canvasHeight <= 0) return;
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const node of list) {
        const width = node.measured?.width ?? NODE_WIDTH;
        const height = node.measured?.height ?? 96;
        minX = Math.min(minX, node.position.x);
        minY = Math.min(minY, node.position.y);
        maxX = Math.max(maxX, node.position.x + width);
        maxY = Math.max(maxY, node.position.y + height);
      }
      const spanX = Math.max(1, maxX - minX);
      const spanY = Math.max(1, maxY - minY);
      const raw = Math.min(
        (canvasWidth - FIT_PADDING * 2) / spanX,
        (canvasHeight - FIT_PADDING * 2) / spanY,
      );
      const zoom = Math.max(FIT_MIN_ZOOM, Math.min(FIT_MAX_ZOOM, raw));
      void setViewport(
        {
          x: (canvasWidth - spanX * zoom) / 2 - minX * zoom,
          y: (canvasHeight - spanY * zoom) / 2 - minY * zoom,
          zoom,
        },
        { duration },
      );
    },
    [setViewport],
  );

  const open = useCallback(
    (workflow: WorkflowView) => {
      const flowEdges = toFlowEdges(workflow.graph);
      const stored = toFlowNodes(workflow.graph);
      // "manual" means somebody dragged these cards on purpose, so their coordinates win. Anything
      // else (templates, older graphs, imported JSON) is laid out here, before the first paint, so
      // the canvas never opens on a pile of overlapping boxes.
      const keepStored =
        workflow.graph.layout === "manual" &&
        layoutIsClean(stored.map((node) => ({ ...layoutInput(node), position: node.position })));
      const flowNodes = keepStored ? stored : withLayout(stored, flowEdges);
      setLayoutMode(workflow.graph.layout === "manual" ? "manual" : "auto");
      setNodes(flowNodes);
      setEdges(flowEdges);
      setVersion(workflow.version);
      setDirty(false);
      setResult(null);
      setSelectedNodeId(null);
      history.current = [];
      future.current = [];
      setHistoryVersion((value) => value + 1);
      pendingFit.current = true;
      window.requestAnimationFrame(() => refit());
      window.setTimeout(() => refit(), 220);
    },
    [refit],
  );

  const openRef = useRef(open);
  openRef.current = open;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // First paint uses estimated card heights; once React Flow has measured every card, lay it out
  // again with the real boxes so a two-line summary cannot push its neighbour out of line.
  useEffect(() => {
    if (!pendingFit.current || !nodesInitialized) return;
    pendingFit.current = false;
    setNodes((current) => {
      const next = withLayout(current, edgesRef.current);
      const moved = next.some(
        (node, index) => node.position.x !== current[index]!.position.x || node.position.y !== current[index]!.position.y,
      );
      return moved ? next : current;
    });
    window.requestAnimationFrame(() => refit());
    window.setTimeout(() => refit(), 200);
  }, [refit, nodesInitialized]);
  useEffect(() => {
    const workflow = workflows.find((entry) => entry.id === selectedId);
    // Re-open only when the selected id changes, not when its metadata updates.
    if (workflow) openRef.current(workflow);
  }, [selectedId]);

  const snapshot = useCallback(() => {
    history.current = [...history.current.slice(-40), { nodes, edges }];
    future.current = [];
    setHistoryVersion((value) => value + 1);
  }, [nodes, edges]);

  const undo = useCallback(() => {
    const previous = history.current.pop();
    if (!previous) return;
    future.current = [...future.current, { nodes, edges }];
    setNodes(previous.nodes);
    setEdges(previous.edges);
    setDirty(true);
    setHistoryVersion((value) => value + 1);
  }, [nodes, edges]);

  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    history.current = [...history.current, { nodes, edges }];
    setNodes(next.nodes);
    setEdges(next.edges);
    setDirty(true);
    setHistoryVersion((value) => value + 1);
  }, [nodes, edges]);

  const addNode = useCallback(
    (kind: NodeKind, position?: { x: number; y: number }) => {
      snapshot();
      const desired = position ?? { x: 240 + Math.random() * 120, y: 120 + Math.random() * 160 };
      const node: RouteFlowNode = {
        id: newId(kind),
        type: "routeNode",
        position: findFreeSlot(
          nodes.map((entry) => ({
            position: entry.position,
            width: entry.measured?.width,
            height: entry.measured?.height,
          })),
          desired,
        ),
        data: { kind, config: JSON.parse(JSON.stringify(DEFAULT_CONFIG[kind])) as Record<string, unknown> },
      };
      setNodes((current) => [...current, node]);
      setSelectedNodeId(node.id);
      setShowConfig(true);
      setDirty(true);
      setLibraryOpen(false);
    },
    [nodes, snapshot],
  );

  const onNodesChange = useCallback(
    (changes: NodeChangeset<RouteFlowNode>) => {
      const removed = changes.toArray().some((change) => change.type === "remove");
      if (removed) snapshot();
      setNodes((current) => changes.applyTo(current));
      if (removed) setDirty(true);
    },
    [snapshot],
  );

  const onEdgesChange = useCallback(
    (changes: EdgeChangeset<Edge>) => {
      const removed = changes.toArray().some((change) => change.type === "remove");
      if (removed) snapshot();
      setEdges((current) => changes.applyTo(current));
      if (removed) setDirty(true);
    },
    [snapshot],
  );

  const onConnect = useCallback(
    (connection: Connection) => {
      snapshot();
      const label = connection.sourceHandle === "true" ? "Yes" : connection.sourceHandle === "false" ? "No" : undefined;
      setEdges((current) =>
        addEdge(
          {
            ...connection,
            id: `${connection.source}-${connection.sourceHandle ?? "next"}-${connection.target}-${Math.random()
              .toString(36)
              .slice(2, 6)}`,
            label,
          },
          current,
        ),
      );
      setDirty(true);
    },
    [snapshot],
  );

  const updateNodeConfig = useCallback((id: string, patch: Record<string, unknown>) => {
    setNodes((current) =>
      current.map((node) =>
        node.id === id ? { ...node, data: { ...node.data, config: { ...node.data.config, ...patch } } } : node,
      ),
    );
    setDirty(true);
  }, []);

  const graph = useMemo(() => toGraph(nodes, edges, layoutMode), [nodes, edges, layoutMode]);

  // Local validation gives immediate feedback; the backend re-validates before anything is stored.
  useEffect(() => {
    const validation = validateWorkflowGraph(graph);
    setIssues(validation.issues);
    const invalidIds = new Set(
      validation.issues.filter((issue) => issue.severity === "error" && issue.nodeId).map((issue) => issue.nodeId!),
    );
    setNodes((current) =>
      current.map((node) => {
        const invalid = invalidIds.has(node.id);
        if (Boolean(node.data.invalid) === invalid) return node;
        return { ...node, data: { ...node.data, invalid } };
      }),
    );
  }, [graph]);

  const save = useCallback(async () => {
    if (!selected) return;
    setSaving(true);
    try {
      const response = await api.patch<{ workflow: WorkflowView }>(`/admin/api/workflows/${selected.id}`, {
        graph,
        version,
      });
      setVersion(response.workflow.version);
      setDirty(false);
      setWorkflows((current) => current.map((entry) => (entry.id === selected.id ? response.workflow : entry)));
      toast.push("Workflow saved", "good");
    } catch (error) {
      toast.push(
        error instanceof ApiError && error.status === 409
          ? "This workflow changed elsewhere. Reload it before saving."
          : error instanceof Error
            ? error.message
            : "Save failed",
        "bad",
      );
    } finally {
      setSaving(false);
    }
  }, [graph, selected, toast, version]);

  const runTest = useCallback(async () => {
    if (!selected) return;
    setTesting(true);
    setResult(null);
    try {
      const response = await api.post<TestResult>(`/admin/api/workflows/${selected.id}/test`, {
        model: testModel.trim() || "auto",
        send: sendReal,
      });
      setResult(response);
      // Walk the trace on the canvas so the route is visible, not just its final state.
      const statuses = new Map<string, TestStep["status"]>();
      for (const node of nodes) statuses.set(node.id, "skipped");
      setNodes((current) => current.map((node) => ({ ...node, data: { ...node.data, status: "pending" } })));
      for (const [index, step] of response.steps.entries()) {
        await new Promise((resolve) => setTimeout(resolve, 170));
        statuses.set(step.nodeId, step.status);
        setNodes((current) =>
          current.map((node) => ({
            ...node,
            data: {
              ...node.data,
              status:
                node.id === step.nodeId
                  ? index === response.steps.length - 1
                    ? step.status
                    : "running"
                  : statuses.get(node.id),
            },
          })),
        );
      }
      setNodes((current) =>
        current.map((node) => ({ ...node, data: { ...node.data, status: statuses.get(node.id) ?? "skipped" } })),
      );
      toast.push(
        response.ok
          ? `Route resolved: ${response.selection.provider}/${response.selection.model}`
          : response.error?.message ?? "The workflow produced no route",
        response.ok ? "good" : "bad",
      );
      setWorkflows((current) =>
        current.map((entry) =>
          entry.id === selected.id
            ? { ...entry, lastTestedAt: new Date().toISOString(), lastTestStatus: response.ok ? "ok" : "failed" }
            : entry,
        ),
      );
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Test failed", "bad");
    } finally {
      setTesting(false);
    }
  }, [nodes, selected, sendReal, testModel, toast]);

  const autoLayout = useCallback(() => {
    snapshot();
    setNodes((current) => withLayout(current, edges));
    setLayoutMode("auto");
    setDirty(true);
    window.requestAnimationFrame(() => refit());
    window.setTimeout(() => refit(), 220);
  }, [edges, refit, snapshot]);

  const focusNode = useCallback(
    (nodeId?: string) => {
      if (!nodeId) return;
      setSelectedNodeId(nodeId);
      setShowConfig(true);
      const node = nodes.find((entry) => entry.id === nodeId);
      if (node) setCenter(node.position.x + 116, node.position.y + 52, { zoom: 1.1, duration: 350 });
    },
    [nodes, setCenter],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
      if (typing) return;
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      } else if (meta && event.key.toLowerCase() === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
      } else if (meta && (event.key.toLowerCase() === "y" || (event.key.toLowerCase() === "z" && event.shiftKey))) {
        event.preventDefault();
        redo();
      } else if (event.key === "Escape") {
        setSelectedNodeId(null);
        setLibraryOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [redo, save, undo]);

  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (!dirty) return;
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  const createFromTemplate = async (templateId: string | null) => {
    setCreating(false);
    try {
      if (templateId) {
        const response = await api.post<{ workflow: WorkflowView }>(`/admin/api/workflows/templates/${templateId}`);
        setWorkflows((current) => [response.workflow, ...current]);
        setSelectedId(response.workflow.id);
        toast.push("Workflow created from template", "good");
      } else {
        const response = await api.post<{ workflow: WorkflowView }>("/admin/api/workflows", {
          name: "New workflow",
          description: null,
          graph: {
            nodes: [
              { id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } },
              { id: "send", type: "routeNode", position: { x: 260, y: 0 }, data: { kind: "send", config: {} } },
            ],
            edges: [{ id: "start-next-send", source: "start", target: "send", sourceHandle: null }],
          },
        });
        setWorkflows((current) => [response.workflow, ...current]);
        setSelectedId(response.workflow.id);
        toast.push("Blank workflow created", "good");
      }
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not create the workflow", "bad");
    }
  };

  const duplicate = async () => {
    if (!selected) return;
    try {
      const response = await api.post<{ workflow: WorkflowView }>(`/admin/api/workflows/${selected.id}/duplicate`);
      setWorkflows((current) => [response.workflow, ...current]);
      setSelectedId(response.workflow.id);
      toast.push("Workflow duplicated", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Duplicate failed", "bad");
    }
  };

  const exportWorkflow = async () => {
    if (!selected) return;
    try {
      const payload = await api.get<Record<string, unknown>>(`/admin/api/workflows/${selected.id}/export`);
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a");
      anchor.href = url;
      anchor.download = `${selected.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Export failed", "bad");
    }
  };

  const importFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { name?: string; graph?: unknown };
      const graphCandidate = (parsed.graph ?? parsed) as WorkflowGraph;
      const validation = validateWorkflowGraph(graphCandidate);
      setImportPreview({
        name: typeof parsed.name === "string" ? parsed.name : file.name.replace(/\.json$/i, ""),
        graph: graphCandidate,
        issues: validation.issues,
      });
    } catch {
      toast.push("That file is not valid workflow JSON", "bad");
    }
  };

  const confirmImport = async () => {
    if (!importPreview) return;
    try {
      const response = await api.post<{ workflow: WorkflowView }>("/admin/api/workflows/import", {
        document: { name: importPreview.name, graph: importPreview.graph },
      });
      setWorkflows((current) => [response.workflow, ...current]);
      setSelectedId(response.workflow.id);
      setImportPreview(null);
      toast.push("Workflow imported as a draft", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Import failed", "bad");
    }
  };

  const setAliases = async (aliases: string[]) => {
    if (!selected) return;
    try {
      await api.put(`/admin/api/workflows/${selected.id}/aliases`, { aliases });
      await load();
      toast.push("Aliases updated", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not update aliases", "bad");
    }
  };

  const toggleActive = async () => {
    if (!selected) return;
    try {
      const path = selected.status === "active" ? "deactivate" : "activate";
      const response = await api.post<{ workflow: WorkflowView }>(`/admin/api/workflows/${selected.id}/${path}`);
      setWorkflows((current) => current.map((entry) => (entry.id === selected.id ? response.workflow : entry)));
      toast.push(selected.status === "active" ? "Workflow deactivated" : "Workflow activated", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Could not change status", "bad");
    }
  };

  const remove = async () => {
    if (!selected) return;
    try {
      await api.del(`/admin/api/workflows/${selected.id}`);
      setWorkflows((current) => current.filter((entry) => entry.id !== selected.id));
      setSelectedId(null);
      setDeleting(false);
      toast.push("Workflow deleted", "good");
    } catch (error) {
      toast.push(error instanceof Error ? error.message : "Delete failed", "bad");
    }
  };

  const library = useMemo(() => {
    const term = query.trim().toLowerCase();
    const groups = new Map<string, typeof NODE_DEFINITIONS>();
    for (const definition of NODE_DEFINITIONS) {
      if (
        term &&
        !definition.label.toLowerCase().includes(term) &&
        !definition.description.toLowerCase().includes(term)
      ) {
        continue;
      }
      const list = groups.get(definition.category) ?? [];
      list.push(definition);
      groups.set(definition.category, list);
    }
    return groups;
  }, [query]);

  const errorCount = issues.filter((issue) => issue.severity === "error").length;

  if (workflows.length === 0) {
    return (
      <div className="stack">
        <div className="routing-empty">
          <Workflow size={26} />
          <h2>No routing workflows yet</h2>
          <p className="muted">
            A workflow is a picture of how a request should be routed. Start from a template and adjust it, or begin
            with a blank canvas.
          </p>
          <div className="row" style={{ justifyContent: "center" }}>
            <Button variant="primary" onClick={() => setCreating(true)}>Start from a template</Button>
            <Button onClick={() => void createFromTemplate(null)}>Blank workflow</Button>
          </div>
        </div>
        {creating && (
          <TemplatePicker templates={templates} onClose={() => setCreating(false)} onPick={(id) => void createFromTemplate(id)} />
        )}
      </div>
    );
  }

  return (
    <div className="routing-studio">
      <div className="routing-toolbar">
        <div className="row" style={{ gap: 8 }}>
          <select
            className="input routing-select"
            value={selectedId ?? ""}
            onChange={(event) => {
              if (dirty && !window.confirm("Discard unsaved changes to this workflow?")) return;
              setSelectedId(event.target.value);
            }}
            aria-label="Workflow"
          >
            {workflows.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
                {entry.status === "active" ? " · active" : ""}
              </option>
            ))}
          </select>
          <Badge tone={selected?.status === "active" ? "good" : "default"}>{selected?.status ?? "draft"}</Badge>
          {dirty && <Badge tone="warn">unsaved</Badge>}
        </div>
        <div className="row" style={{ gap: 6 }}>
          <Button size="sm" onClick={() => setCreating(true)} aria-label="New workflow">
            <Plus size={13} /> New
          </Button>
          <Button size="sm" onClick={() => void save()} disabled={!dirty || saving} aria-label="Save workflow">
            {saving ? <LoaderCircle size={13} className="spin" /> : <Save size={13} />} Save
          </Button>
          <Button size="sm" onClick={() => void runTest()} disabled={testing} aria-label="Test workflow">
            {testing ? <LoaderCircle size={13} className="spin" /> : <FlaskConical size={13} />} Test
          </Button>
          <Button
            size="sm"
            variant={selected?.status === "active" ? "default" : "primary"}
            onClick={() => void toggleActive()}
            disabled={!selected || errorCount > 0}
            title={errorCount > 0 ? "Fix the validation errors before activating" : undefined}
          >
            {selected?.status === "active" ? "Deactivate" : "Activate"}
          </Button>
          <button
            ref={moreButton}
            type="button"
            className="icon-btn"
            aria-label="More workflow actions"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <ChevronDown size={14} />
          </button>
          <Popover
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            anchorRef={moreButton}
            label="Workflow actions"
            align="end"
            minWidth={190}
            autoFocus
          >
            <button type="button" role="menuitem" className="popover-item" onClick={() => { setMoreOpen(false); void duplicate(); }}>
              <Copy size={13} /> Duplicate
            </button>
            <button type="button" role="menuitem" className="popover-item" onClick={() => { setMoreOpen(false); void exportWorkflow(); }}>
              <Download size={13} /> Export JSON
            </button>
            <button type="button" role="menuitem" className="popover-item" onClick={() => { setMoreOpen(false); fileInput.current?.click(); }}>
              <Upload size={13} /> Import JSON
            </button>
            <hr className="popover-sep" />
            <button type="button" role="menuitem" className="popover-item danger" onClick={() => { setMoreOpen(false); setDeleting(true); }}>
              <Trash2 size={13} /> Delete workflow
            </button>
          </Popover>
          <input
            ref={fileInput}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void importFile(file);
              event.target.value = "";
            }}
          />
        </div>
      </div>

      <div className={`routing-shell${showConfig ? "" : " config-collapsed"}${libraryOpen ? " library-open" : ""}`}>
        <aside className="routing-library" aria-label="Node library">
          <div className="routing-library-head">
            <label className="search-box">
              <Search size={14} />
              <input
                className="input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a node"
                aria-label="Find a node"
              />
            </label>
            <Button size="sm" variant="ghost" className="library-close" onClick={() => setLibraryOpen(false)}>
              Close
            </Button>
          </div>
          <p className="faint" style={{ fontSize: 11 }}>Drag a node onto the canvas, or click to add it.</p>
          {[...library.entries()].map(([category, definitions]) => (
            <div key={category} className="routing-library-group">
              <div className="filter-label">{category}</div>
              {definitions.map((definition) => (
                <button
                  key={definition.kind}
                  type="button"
                  className={`library-node tone-${definition.category}`}
                  draggable
                  onDragStart={(event) => {
                    event.dataTransfer.setData("application/glitchroute-node", definition.kind);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onClick={() => addNode(definition.kind)}
                  title={definition.description}
                >
                  <strong>{definition.label}</strong>
                  <span>{definition.description}</span>
                </button>
              ))}
            </div>
          ))}
        </aside>

        <div
          ref={canvasRef}
          className="routing-canvas"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const kind = event.dataTransfer.getData("application/glitchroute-node") as NodeKind;
            if (!kind) return;
            const bounds = (event.currentTarget as HTMLElement).getBoundingClientRect();
            addNode(kind, { x: event.clientX - bounds.left - 100, y: event.clientY - bounds.top - 40 });
          }}
        >
          <ReactFlow
            nodes={nodes}
            edges={renderedEdges}
            nodeTypes={nodeTypes}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            onConnect={onConnect}
            onNodeClick={(_, node) => {
              setSelectedNodeId(node.id);
              setShowConfig(true);
            }}
            onPaneClick={() => setSelectedNodeId(null)}
            onNodeDragStop={() => {
              setLayoutMode("manual");
              setDirty(true);
            }}
            deleteKeyCode={null}
            defaultEdgeOptions={{
              markerEnd: { type: MarkerType.ArrowClosed },
              style: { strokeWidth: 1.5 },
              labelBgPadding: [5, 2],
              labelBgBorderRadius: 4,
              labelBgStyle: { fill: "var(--surface, #fff)", fillOpacity: 0.95 },
              labelStyle: { fontSize: 10, fontWeight: 600, fill: "var(--muted, #6b7280)" },
            }}
            fitView
            minZoom={0.2}
            maxZoom={1.8}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={18} size={1} />
            <MiniMap pannable zoomable className="routing-minimap" />
            <Controls showInteractive={false} />
            <Panel position="top-left" className="routing-hint">
              <span className="faint">
                {nodes.length} nodes · {edges.length} connections
              </span>
              <Button size="sm" variant="ghost" className="library-toggle" onClick={() => setLibraryOpen(true)}>
                <Layers size={13} /> Nodes
              </Button>
            </Panel>
            <Panel position="bottom-center" className="routing-dock">
              <Button size="sm" variant="ghost" onClick={undo} disabled={history.current.length === 0} aria-label="Undo">
                <Undo2 size={13} />
              </Button>
              <Button size="sm" variant="ghost" onClick={redo} disabled={future.current.length === 0} aria-label="Redo">
                <Redo2 size={13} />
              </Button>
              <span className="dock-sep" />
              <Button size="sm" variant="ghost" onClick={() => zoomOut()} aria-label="Zoom out"><Minus size={13} /></Button>
              <Button size="sm" variant="ghost" onClick={() => zoomIn()} aria-label="Zoom in"><Plus size={13} /></Button>
              <Button size="sm" variant="ghost" onClick={() => refit(250)} aria-label="Fit to screen">
                <Maximize2 size={13} />
              </Button>
              <span className="dock-sep" />
              <Button size="sm" variant="ghost" onClick={autoLayout}>Auto layout</Button>
              <span className="dock-sep" />
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShowConfig((value) => !value)}
                aria-label={showConfig ? "Hide settings" : "Show settings"}
              >
                {showConfig ? <PanelRightClose size={13} /> : <PanelRightOpen size={13} />}
              </Button>
              <span hidden>{historyVersion}</span>
            </Panel>
          </ReactFlow>
        </div>

        {showConfig && (
          <aside className="routing-config" aria-label="Configuration">
            <NodeSettings
              node={activeNode}
              providers={providers}
              accounts={accounts}
              models={models}
              onChange={updateNodeConfig}
              onRename={(label) =>
                setNodes((current) =>
                  current.map((node) => (node.id === activeNode?.id ? { ...node, data: { ...node.data, label } } : node)),
                )
              }
              onDelete={() => {
                if (!activeNode) return;
                snapshot();
                setNodes((current) => current.filter((node) => node.id !== activeNode.id));
                setEdges((current) => current.filter((edge) => edge.source !== activeNode.id && edge.target !== activeNode.id));
                setSelectedNodeId(null);
                setDirty(true);
              }}
            />
            <WorkflowSettings
              workflow={selected}
              aliasOwners={aliasOwners}
              onAliases={setAliases}
              onRename={async (name, description) => {
                if (!selected) return;
                try {
                  const response = await api.patch<{ workflow: WorkflowView }>(`/admin/api/workflows/${selected.id}`, {
                    name,
                    description,
                  });
                  setWorkflows((current) => current.map((entry) => (entry.id === selected.id ? response.workflow : entry)));
                } catch (error) {
                  toast.push(error instanceof Error ? error.message : "Rename failed", "bad");
                }
              }}
            />
            <TestPanel
              result={result}
              testing={testing}
              testModel={testModel}
              sendReal={sendReal}
              onModel={setTestModel}
              onSendReal={setSendReal}
              onRun={() => void runTest()}
              onFocus={focusNode}
            />
            <div className="routing-issues">
              <div className="row between">
                <span className="filter-label">Validation</span>
                <Badge tone={errorCount > 0 ? "bad" : issues.length > 0 ? "warn" : "good"}>
                  {errorCount} errors · {issues.length - errorCount} notes
                </Badge>
              </div>
              {issues.length === 0 && (
                <p className="faint" style={{ fontSize: 12 }}>No problems found. This graph can be activated.</p>
              )}
              {issues.map((issue, index) => (
                <button
                  key={`${issue.message}-${index}`}
                  type="button"
                  className={`issue-row issue-${issue.severity}`}
                  onClick={() => focusNode(issue.nodeId)}
                >
                  {issue.severity === "error" ? <TriangleAlert size={13} /> : <Workflow size={13} />}
                  <span>{issue.message}</span>
                </button>
              ))}
            </div>
          </aside>
        )}
      </div>

      {creating && (
        <TemplatePicker templates={templates} onClose={() => setCreating(false)} onPick={(id) => void createFromTemplate(id)} />
      )}
      {deleting && selected && (
        <Modal title={`Delete ${selected.name}?`} onClose={() => setDeleting(false)}>
          <p className="muted">
            {selected.aliases.length > 0
              ? `This workflow still answers ${selected.aliases.join(", ")}. Remove those aliases first.`
              : "The workflow and its version history are removed. This cannot be undone."}
          </p>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Button variant="ghost" onClick={() => setDeleting(false)}>Cancel</Button>
            <Button variant="danger" onClick={() => void remove()} disabled={selected.aliases.length > 0}>
              Delete
            </Button>
          </div>
        </Modal>
      )}
      {importPreview && (
        <Modal title="Import workflow" onClose={() => setImportPreview(null)} wide>
          <div className="stack">
            <Field label="Name">
              <input
                className="input"
                value={importPreview.name}
                onChange={(event) => setImportPreview({ ...importPreview, name: event.target.value })}
              />
            </Field>
            <p className="muted">
              {importPreview.graph.nodes?.length ?? 0} nodes · {importPreview.graph.edges?.length ?? 0} connections. It
              will be imported as a draft with no aliases.
            </p>
            {importPreview.issues.length > 0 && (
              <div className="stack" style={{ gap: 4 }}>
                {importPreview.issues.map((issue, index) => (
                  <span key={index} className={`issue-text issue-${issue.severity}`}>{issue.message}</span>
                ))}
              </div>
            )}
            <div className="row" style={{ justifyContent: "flex-end" }}>
              <Button variant="ghost" onClick={() => setImportPreview(null)}>Cancel</Button>
              <Button
                variant="primary"
                onClick={() => void confirmImport()}
                disabled={importPreview.issues.some((issue) => issue.severity === "error")}
              >
                Import draft
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

function TemplatePicker({
  templates,
  onClose,
  onPick,
}: {
  templates: TemplateSummary[];
  onClose: () => void;
  onPick: (id: string) => void;
}) {
  return (
    <Modal title="Start a workflow" onClose={onClose} wide>
      <div className="stack">
        <p className="muted">Every template is a working graph you can test immediately.</p>
        {templates.length === 0 ? (
          <div className="row"><Spinner /><span className="muted">Loading templates…</span></div>
        ) : (
          <div className="template-grid">
            {templates.map((template) => (
              <button key={template.id} type="button" className="template-card" onClick={() => onPick(template.id)}>
                <strong>{template.name}</strong>
                <span className="muted">{template.summary}</span>
                <span className="faint">
                  {template.nodeCount} nodes{template.aliases.length ? ` · answers ${template.aliases.join(", ")}` : ""}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function NodeSettings({
  node,
  providers,
  accounts,
  models,
  onChange,
  onRename,
  onDelete,
}: {
  node: RouteFlowNode | null;
  providers: ProviderRow[];
  accounts: AccountRow[];
  models: ModelRow[];
  onChange: (id: string, patch: Record<string, unknown>) => void;
  onRename: (label: string) => void;
  onDelete: () => void;
}) {
  if (!node) {
    return (
      <div className="routing-config-block">
        <div className="filter-label">Node settings</div>
        <p className="muted" style={{ fontSize: 12 }}>
          Select a node to configure it. Drag from a node's right edge to connect it to the next step.
        </p>
        <p className="faint" style={{ fontSize: 11 }}>{NODE_DEFINITIONS.length} node types are available in the library.</p>
      </div>
    );
  }
  const definition = NODE_DEFINITIONS.find((entry) => entry.kind === node.data.kind);
  const fields = NODE_FIELDS[node.data.kind];
  return (
    <div className="routing-config-block">
      <div className="row between">
        <span className="filter-label">Node settings</span>
        <Button size="sm" variant="ghost" onClick={onDelete} aria-label="Delete node"><Trash2 size={13} /></Button>
      </div>
      <div className="stack" style={{ gap: 6 }}>
        <strong>{definition?.label}</strong>
        <p className="muted" style={{ fontSize: 12 }}>{definition?.description}</p>
        <p className="faint" style={{ fontSize: 11 }}>Summary: {nodeSummary(node.data)}</p>
      </div>
      <Field label="Label" hint="Optional name shown on the canvas">
        <input
          className="input"
          value={node.data.label ?? ""}
          placeholder={definition?.label}
          onChange={(event) => onRename(event.target.value)}
        />
      </Field>
      {fields.map((field) => (
        <ConfigField
          key={field.key}
          field={field}
          value={node.data.config[field.key]}
          providers={providers}
          accounts={accounts}
          models={models}
          onChange={(value) => onChange(node.id, { [field.key]: value })}
        />
      ))}
    </div>
  );
}

function ConfigField({
  field,
  value,
  providers,
  accounts,
  models,
  onChange,
}: {
  field: FieldSpec;
  value: unknown;
  providers: ProviderRow[];
  accounts: AccountRow[];
  models: ModelRow[];
  onChange: (value: unknown) => void;
}) {
  if (field.type === "boolean") {
    return (
      <label className="switch">
        <input type="checkbox" checked={value !== false} onChange={(event) => onChange(event.target.checked)} />
        <span>{field.label}</span>
      </label>
    );
  }
  if (field.type === "select" || field.type === "strategies") {
    const options = field.type === "strategies" ? STRATEGY_OPTIONS : field.options ?? [];
    return (
      <Field label={field.label} hint={field.hint}>
        <select
          className="input"
          value={String(value ?? options[0]?.value ?? "")}
          onChange={(event) => onChange(event.target.value)}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </Field>
    );
  }
  if (field.type === "number") {
    return (
      <Field label={field.label} hint={field.hint}>
        <input
          className="input"
          type="number"
          min={field.min}
          max={field.max}
          step={field.max !== undefined && field.max <= 1 ? 0.05 : 1}
          value={Number(value ?? field.min ?? 0)}
          onChange={(event) => onChange(Number(event.target.value))}
        />
      </Field>
    );
  }
  if (field.type === "textarea") {
    return (
      <Field label={field.label} hint={field.hint}>
        <textarea className="input" rows={2} value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} />
      </Field>
    );
  }
  if (field.type === "text") {
    return (
      <Field label={field.label} hint={field.hint}>
        <input className="input" value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} />
      </Field>
    );
  }

  const selected = Array.isArray(value) ? (value as string[]) : [];
  const options: Array<{ value: string; label: string }> =
    field.type === "providers"
      ? providers.map((provider) => ({ value: provider.id, label: provider.name }))
      : field.type === "accounts"
        ? accounts.map((account) => ({
            value: account.id,
            label: `${providers.find((provider) => provider.id === account.providerId)?.name ?? account.providerId} / ${account.label}`,
          }))
        : field.type === "models"
          ? [...new Set(models.map((model) => model.modelId))].sort().map((id) => ({ value: id, label: id }))
          : field.type === "capabilities"
            ? CAPABILITY_OPTIONS
            : FREE_CATEGORY_OPTIONS;

  const toggle = (option: string) => {
    onChange(selected.includes(option) ? selected.filter((entry) => entry !== option) : [...selected, option]);
  };

  if (options.length === 0) {
    return (
      <Field label={field.label} hint={field.hint}>
        <p className="faint" style={{ fontSize: 12 }}>Nothing to choose from yet. Connect a provider first.</p>
      </Field>
    );
  }

  return (
    <Field label={field.label} hint={field.hint}>
      <div className="config-chips">
        {options.slice(0, 60).map((option) => (
          <button
            key={option.value}
            type="button"
            className={`chip ${selected.includes(option.value) ? "chip-active" : ""}`}
            aria-pressed={selected.includes(option.value)}
            onClick={() => toggle(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
      {selected.length > 0 && <p className="faint" style={{ fontSize: 11 }}>{selected.join(", ")}</p>}
    </Field>
  );
}

function WorkflowSettings({
  workflow,
  aliasOwners,
  onAliases,
  onRename,
}: {
  workflow: WorkflowView | null;
  aliasOwners: Record<string, string>;
  onAliases: (aliases: string[]) => Promise<void>;
  onRename: (name: string, description: string | null) => Promise<void>;
}) {
  const [name, setName] = useState(workflow?.name ?? "");
  const [description, setDescription] = useState(workflow?.description ?? "");
  const [alias, setAlias] = useState("");
  useEffect(() => {
    setName(workflow?.name ?? "");
    setDescription(workflow?.description ?? "");
  }, [workflow?.id, workflow?.name, workflow?.description]);
  if (!workflow) return null;
  const conflict = alias.trim() && aliasOwners[alias.trim()] && aliasOwners[alias.trim()] !== workflow.id;
  return (
    <div className="routing-config-block">
      <div className="filter-label">Workflow</div>
      <Field label="Name">
        <input className="input" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field label="Description">
        <textarea className="input" rows={2} value={description} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      <Button
        size="sm"
        onClick={() => void onRename(name.trim() || workflow.name, description.trim() || null)}
        disabled={name.trim() === workflow.name && (description.trim() || null) === workflow.description}
      >
        Save details
      </Button>
      <Field label="Aliases" hint="A client sends the alias as `model`. Only an active workflow answers.">
        <div className="stack" style={{ gap: 6 }}>
          <div className="config-chips">
            {workflow.aliases.map((entry) => (
              <button
                key={entry}
                type="button"
                className="chip chip-active"
                onClick={() => void onAliases(workflow.aliases.filter((value) => value !== entry))}
              >
                {entry} ×
              </button>
            ))}
          </div>
          <div className="row">
            <input className="input" value={alias} placeholder="my-route" onChange={(event) => setAlias(event.target.value)} />
            <Button
              size="sm"
              disabled={Boolean(conflict)}
              onClick={() => {
                const value = alias.trim();
                if (!value) return;
                void onAliases([...workflow.aliases, value]);
                setAlias("");
              }}
            >
              Add
            </Button>
          </div>
          {conflict && <p className="issue-text issue-error">"{alias.trim()}" already belongs to another workflow.</p>}
        </div>
      </Field>
      <p className="faint" style={{ fontSize: 11 }}>
        v{workflow.version} · updated {timeAgo(workflow.updatedAt)} · last tested{" "}
        {workflow.lastTestedAt ? `${timeAgo(workflow.lastTestedAt)} (${workflow.lastTestStatus})` : "never"}
      </p>
    </div>
  );
}

function TestPanel({
  result,
  testing,
  testModel,
  sendReal,
  onModel,
  onSendReal,
  onRun,
  onFocus,
}: {
  result: TestResult | null;
  testing: boolean;
  testModel: string;
  sendReal: boolean;
  onModel: (value: string) => void;
  onSendReal: (value: boolean) => void;
  onRun: () => void;
  onFocus: (nodeId?: string) => void;
}) {
  return (
    <div className="routing-config-block">
      <div className="filter-label">Test</div>
      <Field label="Requested model" hint="The `model` a client would send">
        <input className="input" value={testModel} onChange={(event) => onModel(event.target.value)} />
      </Field>
      <label className="switch">
        <input type="checkbox" checked={sendReal} onChange={(event) => onSendReal(event.target.checked)} />
        <span>Also send a real request</span>
      </label>
      <p className={sendReal ? "issue-text issue-error" : "faint"} style={{ fontSize: 11 }}>
        {sendReal
          ? "This consumes provider quota: one short completion is sent to the selected model."
          : "A dry run only: the gateway resolves the route without calling a provider."}
      </p>
      <Button size="sm" onClick={onRun} disabled={testing}>
        {testing ? <LoaderCircle size={13} className="spin" /> : <FlaskConical size={13} />} Run test
      </Button>
      {result && (
        <div className="stack" style={{ gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <Badge tone={result.ok ? "good" : "bad"}>{result.ok ? "route found" : "no route"}</Badge>
            <span className="faint" style={{ fontSize: 11 }}>{result.durationMs} ms · {result.candidates} candidates</span>
          </div>
          {result.selection.model && (
            <div className="stack" style={{ gap: 2 }}>
              <span className="mono" style={{ fontSize: 12 }}>{result.selection.model}</span>
              <span className="faint" style={{ fontSize: 11 }}>
                {result.selection.provider} / {result.selection.account}
              </span>
              <span className="muted" style={{ fontSize: 11 }}>{result.selection.reason}</span>
            </div>
          )}
          {result.error && <p className="issue-text issue-error">{result.error.message}</p>}
          <div className="trace-list">
            {result.steps.map((step, index) => (
              <button
                key={`${step.nodeId}-${index}`}
                type="button"
                className={`trace-step trace-${step.status}`}
                onClick={() => onFocus(step.nodeId)}
              >
                <span className="trace-dot" />
                <span className="trace-kind">{step.kind}</span>
                <span className="trace-detail">{step.detail}</span>
              </button>
            ))}
          </div>
          {result.live && (
            <pre className="md-pre"><code>{`HTTP ${result.live.status}\n${result.live.body}`}</code></pre>
          )}
        </div>
      )}
    </div>
  );
}
