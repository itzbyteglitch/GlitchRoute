import { memo } from "react";
import { Handle, Position, type NodeProps, type Node } from "@xyflow/react";
import {
  Ban,
  BadgePercent,
  Boxes,
  Brain,
  CheckCircle2,
  Clock,
  CornerDownRight,
  Cpu,
  Gauge,
  HeartPulse,
  Info,
  Layers,
  Play,
  RotateCcw,
  Route,
  Search,
  Send,
  Server,
  Sparkles,
  Timer,
  TriangleAlert,
  UserRound,
  Workflow,
} from "lucide-react";
import { NODE_DEFINITIONS, type NodeKind } from "@glitchroute/core";

export interface RouteNodeData extends Record<string, unknown> {
  kind: NodeKind;
  config: Record<string, unknown>;
  label?: string;
  status?: "pending" | "running" | "passed" | "failed" | "skipped" | "selected";
  invalid?: boolean;
  note?: string;
}

export type RouteFlowNode = Node<RouteNodeData, "routeNode">;

const ICONS: Record<NodeKind, typeof Play> = {
  start: Play,
  context: Info,
  "model-match": Search,
  "provider-match": Boxes,
  "free-eligibility": BadgePercent,
  "capability-match": Sparkles,
  "account-health": HeartPulse,
  quota: Gauge,
  "select-provider": Server,
  "select-account": UserRound,
  "select-model": Cpu,
  "model-group": Layers,
  strategy: Route,
  fallback: CornerDownRight,
  retry: RotateCcw,
  cooldown: Timer,
  exclude: Ban,
  timeout: Clock,
  send: Send,
  return: CheckCircle2,
  error: TriangleAlert,
};

const CATEGORY_TONE: Record<string, string> = {
  entry: "tone-entry",
  condition: "tone-condition",
  selection: "tone-selection",
  reliability: "tone-reliability",
  output: "tone-output",
};

export function nodeTitle(data: RouteNodeData): string {
  return data.label?.trim() || NODE_DEFINITIONS.find((entry) => entry.kind === data.kind)?.label || data.kind;
}

/** One-line summary of what a node is configured to do, shown on the canvas card. */
export function nodeSummary(data: RouteNodeData): string {
  const config = data.config ?? {};
  const list = (value: unknown) => (Array.isArray(value) ? (value as string[]) : []);
  switch (data.kind) {
    case "model-match":
      return `${String(config.operator ?? "equals")} "${String(config.value ?? "")}"`;
    case "provider-match":
      return list(config.providerIds).join(", ") || "no provider chosen";
    case "free-eligibility":
      return list(config.categories).join(", ") || "no category chosen";
    case "capability-match":
      return list(config.capabilities).join(", ") || "no capability chosen";
    case "account-health":
      return config.requireHealthy === false ? "any account" : "healthy accounts only";
    case "quota":
      return `≥ ${Math.round(Number(config.minRemainingFraction ?? 0) * 100)}% left`;
    case "select-provider":
      return list(config.providerIds).join(", ") || "no provider chosen";
    case "select-account":
      return list(config.accountIds).join(", ") || "all eligible accounts";
    case "select-model": {
      const mode = String(config.mode ?? "all");
      if (mode === "free") return "free models only";
      if (mode === "capability") return list(config.capabilities).join(", ") || "capability not set";
      if (mode === "specific") return list(config.models).join(", ") || "no model chosen";
      return "any eligible model";
    }
    case "model-group":
      return list(config.models).join(", ") || "empty group";
    case "strategy":
      return String(config.strategy ?? "auto");
    case "fallback":
    case "retry":
      return `${Number(config.maxAttempts ?? 1)} attempt(s)`;
    case "cooldown":
      return `${Number(config.seconds ?? 30)}s rest`;
    case "exclude":
      return [list(config.providerIds).join(", "), list(config.models).join(", ")].filter(Boolean).join(" · ") || "nothing excluded";
    case "timeout":
      return `${Number(config.ms ?? 30000)} ms`;
    case "error":
      return String(config.message ?? "workflow error");
    default:
      return NODE_DEFINITIONS.find((entry) => entry.kind === data.kind)?.description ?? "";
  }
}

export const RouteNodeCard = memo(function RouteNodeCard({ data, selected }: NodeProps<RouteFlowNode>) {
  const definition = NODE_DEFINITIONS.find((entry) => entry.kind === data.kind);
  const Icon = ICONS[data.kind] ?? Workflow;
  const tone = CATEGORY_TONE[definition?.category ?? "condition"] ?? "tone-condition";
  const branches = definition?.branches === true;
  const status = data.status;
  return (
    <div
      className={`rf-node ${tone}${selected ? " is-selected" : ""}${data.invalid ? " is-invalid" : ""}${
        status ? ` is-${status}` : ""
      }`}
    >
      {data.kind !== "start" && <Handle type="target" position={Position.Left} className="rf-handle" />}
      <div className="rf-node-head">
        <span className="rf-node-icon"><Icon size={15} strokeWidth={2} /></span>
        <div className="rf-node-title">
          <strong>{nodeTitle(data)}</strong>
          <span>{definition?.category}</span>
        </div>
        {status && <span className={`rf-status rf-status-${status}`} aria-label={status} />}
      </div>
      <p className="rf-node-summary">{nodeSummary(data)}</p>
      {data.note && <p className="rf-node-note">{data.note}</p>}
      {data.invalid && <p className="rf-node-error">{data.invalid}</p>}
      {branches ? (
        <>
          <Handle id="true" type="source" position={Position.Right} className="rf-handle rf-handle-yes" style={{ top: "38%" }} />
          <Handle id="false" type="source" position={Position.Right} className="rf-handle rf-handle-no" style={{ top: "74%" }} />
          <span className="rf-branch-label rf-branch-yes">Yes</span>
          <span className="rf-branch-label rf-branch-no">No</span>
        </>
      ) : definition?.terminal ? null : (
        <Handle type="source" position={Position.Right} className="rf-handle" />
      )}
    </div>
  );
});
