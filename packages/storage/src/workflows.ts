import type { WorkflowDocument, WorkflowGraph } from "@glitchroute/core";
import { all, bool, first, jsonParse, now, uuid } from "./db";

export type WorkflowStatus = "draft" | "active" | "disabled";

export interface WorkflowRow {
  id: string;
  name: string;
  description: string | null;
  status: WorkflowStatus;
  is_default: number;
  graph_json: string;
  schema_version: number;
  version: number;
  created_at: string;
  updated_at: string;
  last_tested_at: string | null;
  last_test_status: string | null;
}

export interface WorkflowView {
  id: string;
  name: string;
  description: string | null;
  status: WorkflowStatus;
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

export interface WorkflowExecutionRow {
  id: string;
  workflow_id: string;
  workflow_version: number;
  status: string;
  selected_provider: string | null;
  selected_account: string | null;
  selected_model: string | null;
  execution_trace: string | null;
  duration_ms: number | null;
  error_category: string | null;
  created_at: string;
}

export function emptyGraph(): WorkflowGraph {
  return {
    nodes: [{ id: "start", type: "routeNode", position: { x: 0, y: 0 }, data: { kind: "start", config: {} } }],
    edges: [],
  };
}

export function toWorkflowView(row: WorkflowRow, aliases: string[]): WorkflowView {
  const document = jsonParse<WorkflowDocument | null>(row.graph_json, null);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    status: row.status,
    isDefault: bool(row.is_default),
    schemaVersion: row.schema_version,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastTestedAt: row.last_tested_at,
    lastTestStatus: row.last_test_status,
    graph: document?.graph ?? emptyGraph(),
    aliases,
  };
}

async function aliasesByWorkflow(db: D1Database): Promise<Map<string, string[]>> {
  const rows = await all<{ alias: string; workflow_id: string }>(
    db.prepare("SELECT alias, workflow_id FROM routing_workflow_aliases ORDER BY alias"),
  );
  const map = new Map<string, string[]>();
  for (const row of rows) {
    const list = map.get(row.workflow_id) ?? [];
    list.push(row.alias);
    map.set(row.workflow_id, list);
  }
  return map;
}

export async function listWorkflows(db: D1Database): Promise<WorkflowView[]> {
  const [rows, aliases] = await Promise.all([
    all<WorkflowRow>(db.prepare("SELECT * FROM routing_workflows ORDER BY updated_at DESC")),
    aliasesByWorkflow(db),
  ]);
  return rows.map((row) => toWorkflowView(row, aliases.get(row.id) ?? []));
}

export async function getWorkflow(db: D1Database, id: string): Promise<WorkflowView | null> {
  const row = await first<WorkflowRow>(db.prepare("SELECT * FROM routing_workflows WHERE id = ?").bind(id));
  if (!row) return null;
  const aliases = await all<{ alias: string }>(
    db.prepare("SELECT alias FROM routing_workflow_aliases WHERE workflow_id = ? ORDER BY alias").bind(id),
  );
  return toWorkflowView(row, aliases.map((entry) => entry.alias));
}

export async function createWorkflow(
  db: D1Database,
  input: {
    name: string;
    description: string | null;
    status: WorkflowStatus;
    graph: WorkflowGraph;
    schemaVersion: number;
  },
): Promise<WorkflowView> {
  const ts = now();
  const id = uuid();
  const graphJson = JSON.stringify({ schemaVersion: input.schemaVersion, graph: input.graph });
  await db
    .prepare(
      `INSERT INTO routing_workflows
        (id, name, description, status, is_default, graph_json, schema_version, version, created_at, updated_at, last_tested_at, last_test_status)
       VALUES (?, ?, ?, ?, 0, ?, ?, 1, ?, ?, NULL, NULL)`,
    )
    .bind(id, input.name, input.description, input.status, graphJson, input.schemaVersion, ts, ts)
    .run();
  await db
    .prepare(
      "INSERT INTO routing_workflow_versions (id, workflow_id, version, graph_json, created_at) VALUES (?, ?, 1, ?, ?)",
    )
    .bind(uuid(), id, graphJson, ts)
    .run();
  return (await getWorkflow(db, id))!;
}

export interface WorkflowPatch {
  name?: string;
  description?: string | null;
  graph?: WorkflowGraph;
  schemaVersion?: number;
  status?: WorkflowStatus;
}

/** Returns the new version, or null when `expectedVersion` no longer matches (someone else saved). */
export async function updateWorkflow(
  db: D1Database,
  id: string,
  patch: WorkflowPatch,
  expectedVersion?: number,
): Promise<number | null> {
  const existing = await first<WorkflowRow>(
    db.prepare("SELECT * FROM routing_workflows WHERE id = ?").bind(id),
  );
  if (!existing) return null;
  if (expectedVersion !== undefined && existing.version !== expectedVersion) return null;
  const nextVersion = existing.version + 1;
  const graphJson = patch.graph
    ? JSON.stringify({ schemaVersion: patch.schemaVersion ?? existing.schema_version, graph: patch.graph })
    : existing.graph_json;
  const ts = now();
  const result = await db
    .prepare(
      `UPDATE routing_workflows
       SET name = ?, description = ?, status = ?, graph_json = ?, schema_version = ?, version = ?, updated_at = ?
       WHERE id = ? AND version = ?`,
    )
    .bind(
      patch.name ?? existing.name,
      patch.description === undefined ? existing.description : patch.description,
      patch.status ?? existing.status,
      graphJson,
      patch.schemaVersion ?? existing.schema_version,
      nextVersion,
      ts,
      id,
      existing.version,
    )
    .run();
  if ((result.meta?.changes ?? 0) === 0) return null;
  await db
    .prepare(
      "INSERT INTO routing_workflow_versions (id, workflow_id, version, graph_json, created_at) VALUES (?, ?, ?, ?, ?)",
    )
    .bind(uuid(), id, nextVersion, graphJson, ts)
    .run();
  return nextVersion;
}

export async function setWorkflowStatus(db: D1Database, id: string, status: WorkflowStatus) {
  await db.prepare("UPDATE routing_workflows SET status = ?, updated_at = ? WHERE id = ?").bind(status, now(), id).run();
}

export async function recordWorkflowTest(
  db: D1Database,
  id: string,
  status: string,
) {
  await db
    .prepare("UPDATE routing_workflows SET last_tested_at = ?, last_test_status = ? WHERE id = ?")
    .bind(now(), status, id)
    .run();
}

export async function deleteWorkflow(db: D1Database, id: string) {
  await db.prepare("DELETE FROM routing_workflow_aliases WHERE workflow_id = ?").bind(id).run();
  await db.prepare("DELETE FROM routing_workflow_versions WHERE workflow_id = ?").bind(id).run();
  await db.prepare("DELETE FROM routing_workflows WHERE id = ?").bind(id).run();
}

export async function setWorkflowAliases(db: D1Database, id: string, aliases: string[]) {
  await db.prepare("DELETE FROM routing_workflow_aliases WHERE workflow_id = ?").bind(id).run();
  for (const alias of aliases) {
    await db
      .prepare(
        "INSERT INTO routing_workflow_aliases (alias, workflow_id, created_at) VALUES (?, ?, ?) ON CONFLICT(alias) DO UPDATE SET workflow_id = excluded.workflow_id",
      )
      .bind(alias, id, now())
      .run();
  }
}

export async function aliasOwners(db: D1Database): Promise<Map<string, string>> {
  const rows = await all<{ alias: string; workflow_id: string }>(
    db.prepare("SELECT alias, workflow_id FROM routing_workflow_aliases"),
  );
  return new Map(rows.map((row) => [row.alias, row.workflow_id]));
}

/** The workflow that answers an incoming `model` name, if any. Only active workflows answer. */
export async function getActiveWorkflowForAlias(
  db: D1Database,
  alias: string,
): Promise<WorkflowView | null> {
  const row = await first<{ workflow_id: string }>(
    db
      .prepare(
        `SELECT a.workflow_id FROM routing_workflow_aliases a
         JOIN routing_workflows w ON w.id = a.workflow_id
         WHERE a.alias = ? AND w.status = 'active' LIMIT 1`,
      )
      .bind(alias),
  );
  if (!row) return null;
  return getWorkflow(db, row.workflow_id);
}

export async function recordWorkflowExecution(
  db: D1Database,
  input: {
    workflowId: string;
    workflowVersion: number;
    status: string;
    selectedProvider: string | null;
    selectedAccount: string | null;
    selectedModel: string | null;
    trace: unknown;
    durationMs: number;
    errorCategory: string | null;
  },
) {
  await db
    .prepare(
      `INSERT INTO routing_workflow_executions
        (id, workflow_id, workflow_version, status, selected_provider, selected_account, selected_model, execution_trace, duration_ms, error_category, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      uuid(),
      input.workflowId,
      input.workflowVersion,
      input.status,
      input.selectedProvider,
      input.selectedAccount,
      input.selectedModel,
      JSON.stringify(input.trace),
      input.durationMs,
      input.errorCategory,
      now(),
    )
    .run();
}

export async function listWorkflowExecutions(
  db: D1Database,
  workflowId: string,
  limit = 20,
): Promise<WorkflowExecutionRow[]> {
  return all<WorkflowExecutionRow>(
    db
      .prepare(
        "SELECT * FROM routing_workflow_executions WHERE workflow_id = ? ORDER BY created_at DESC LIMIT ?",
      )
      .bind(workflowId, Math.min(Math.max(limit, 1), 100)),
  );
}

export async function countWorkflowExecutions(db: D1Database, workflowId: string): Promise<number> {
  const row = await first<{ count: number }>(
    db.prepare("SELECT COUNT(*) AS count FROM routing_workflow_executions WHERE workflow_id = ?").bind(workflowId),
  );
  return row?.count ?? 0;
}
