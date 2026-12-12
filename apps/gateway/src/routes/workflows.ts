import {
  GatewayError,
  ROUTING_PROFILES,
  asObject,
  optionalBoolean,
  optionalNumber,
  optionalString,
  optionalStringArray,
  requireString,
} from "@glitchroute/shared";
import {
  WORKFLOW_SCHEMA_VERSION,
  WORKFLOW_TEMPLATES,
  buildCandidates,
  interpretWorkflow,
  parseWorkflowDocument,
  selectCandidate,
  validateWorkflowGraph,
  type WorkflowGraph,
  type WorkflowPlan,
} from "@glitchroute/core";
import {
  aliasOwners,
  createWorkflow,
  deleteWorkflow,
  getActiveWorkflowForAlias,
  getWorkflow,
  listWorkflowExecutions,
  listWorkflows,
  loadRoutingInput,
  recordAudit,
  recordWorkflowExecution,
  recordWorkflowTest,
  setWorkflowAliases,
  setWorkflowStatus,
  updateWorkflow,
  type WorkflowStatus,
  type WorkflowView,
} from "@glitchroute/storage";
import { requireAdmin } from "../auth/admin";
import type { Env, RequestContext } from "../env";
import { runCompletion } from "../execution/executor";
import { json, readJson } from "../http";

function workflowId(path: string, suffix = ""): string | null {
  const match = new RegExp(`^/admin/api/workflows/([^/]+)${suffix}$`).exec(path);
  return match?.[1] ?? null;
}

function readGraph(body: Record<string, unknown>): WorkflowGraph {
  const value = body.graph ?? body.document ?? body;
  const parsed = parseWorkflowDocument(
    typeof value === "object" && value !== null && "graph" in (value as Record<string, unknown>)
      ? value
      : { schemaVersion: WORKFLOW_SCHEMA_VERSION, graph: value },
  );
  if (!parsed) throw GatewayError.badRequest("That is not a valid workflow graph");
  const validation = validateWorkflowGraph(parsed.graph);
  if (!validation.ok) {
    throw GatewayError.badRequest(
      validation.issues.filter((issue) => issue.severity === "error").map((issue) => issue.message).join(" · "),
    );
  }
  return parsed.graph;
}

/** Aliases a workflow may actually own: well formed, not a built-in profile, not taken. */
async function assignableAliases(
  env: Env,
  desired: string[],
  workflowId: string,
): Promise<{ accepted: string[]; skipped: string[] }> {
  const owners = await aliasOwners(env.DB);
  const accepted: string[] = [];
  const skipped: string[] = [];
  for (const alias of desired) {
    const trimmed = alias.trim();
    if (
      !/^[A-Za-z0-9._:/-]{1,64}$/.test(trimmed) ||
      ROUTING_PROFILES.some((profile) => profile.id === trimmed) ||
      (owners.get(trimmed) && owners.get(trimmed) !== workflowId)
    ) {
      skipped.push(trimmed);
      continue;
    }
    accepted.push(trimmed);
  }
  return { accepted, skipped };
}

function readAliases(value: unknown): string[] {
  const list = optionalStringArray(value, "aliases", 20) ?? [];
  const clean = new Set<string>();
  for (const alias of list) {
    const trimmed = alias.trim();
    if (!/^[A-Za-z0-9._:/-]{1,64}$/.test(trimmed)) {
      throw GatewayError.badRequest(`"${trimmed}" is not a usable alias`);
    }
    if (ROUTING_PROFILES.some((profile) => profile.id === trimmed)) {
      throw GatewayError.badRequest(`"${trimmed}" is a built-in profile and cannot be reassigned`);
    }
    clean.add(trimmed);
  }
  return [...clean];
}

async function candidatesFor(env: Env, requestedModel: string) {
  const snapshot = await loadRoutingInput(env.DB);
  const model = requestedModel.trim() || "auto";
  return {
    snapshot,
    candidates: buildCandidates(
      { ...snapshot, requestedModel: model, kind: "chat", defaultStrategy: "auto" },
      {},
    ),
  };
}

function planSummary(plan: WorkflowPlan) {
  return {
    strategy: plan.strategy ?? null,
    freeOnly: plan.freeOnly,
    freeCategories: plan.freeCategories,
    providers: plan.providers,
    models: plan.models,
    accountIds: plan.accountIds,
    requireHealthy: plan.requireHealthy,
    excludeProviders: plan.excludeProviders,
    excludeModels: plan.excludeModels,
    minQuotaFraction: plan.minQuotaFraction ?? null,
    maxAttempts: plan.maxAttempts,
    cooldownSeconds: plan.cooldownSeconds ?? null,
    timeoutMs: plan.timeoutMs ?? null,
  };
}

async function runTest(env: Env, workflow: WorkflowView, body: Record<string, unknown>) {
  const requestedModel = optionalString(body.model, "model", 200) ?? "auto";
  const send = optionalBoolean(body.send, "send") === true;
  const started = Date.now();
  const { snapshot, candidates } = await candidatesFor(env, requestedModel);
  const result = interpretWorkflow(workflow.graph, { requestedModel, candidates, streaming: false });
  const strategy = result.plan.strategy ?? "auto";
  const selection = selectCandidate(result.pool, {
    strategy,
    requestedModel,
    requirements: {},
    counters: {},
    excluded: [],
    stream: false,
    estimatedPromptTokens: 32,
    random: () => 0.5,
  });
  const winner = selection.candidate;
  const durationMs = Date.now() - started;

  let live: { status: number; body: string } | null = null;
  if (send && result.ok && winner) {
    // Explicitly requested: this consumes provider quota, unlike the dry run above.
    const response = await runCompletion({
      env,
      ctx: {
        env,
        requestId: "workflow-test",
        url: new URL("https://glitchroute.internal/v1/chat/completions"),
        request: new Request("https://glitchroute.internal/v1/chat/completions"),
        ip: null,
        userAgent: "glitchroute-workflow-test",
        waitUntil: () => undefined,
      },
      canonical: {
        model: winner.model,
        messages: [{ role: "user", content: "Reply with the single word OK." }],
        stream: false,
        maxTokens: 16,
        passthrough: {},
        requirements: {},
      },
      clientProtocol: "openai",
      identity: {
        key: {
          id: "workflow-test",
          name: "Workflow test",
          key_prefix: "test",
          key_hash: "",
          enabled: 1,
          revoked_at: null,
          expires_at: null,
          created_at: new Date().toISOString(),
          last_used_at: null,
        },
        policy: {
          key_id: "workflow-test",
          allowed_models: null,
          allowed_combos: null,
          max_requests_per_minute: null,
          max_requests_per_day: null,
          max_tokens_per_day: null,
          max_concurrent: null,
        },
      },
    });
    const text = await response.text();
    live = { status: response.status, body: text.slice(0, 2000) };
  }

  await recordWorkflowTest(env.DB, workflow.id, result.ok ? "ok" : "failed");
  await recordWorkflowExecution(env.DB, {
    workflowId: workflow.id,
    workflowVersion: workflow.version,
    status: result.ok ? (send ? "sent" : "dry-run") : "failed",
    selectedProvider: winner?.providerId ?? null,
    selectedAccount: winner?.accountId ?? null,
    selectedModel: winner?.upstreamModel ?? null,
    trace: { steps: result.trace, plan: planSummary(result.plan), selection: selection.reason },
    durationMs,
    errorCategory: result.error?.category ?? null,
  });

  return {
    ok: result.ok,
    dryRun: !send,
    consumesQuota: send,
    requestedModel,
    durationMs,
    steps: result.trace,
    plan: planSummary(result.plan),
    candidates: result.pool.length,
    selection: {
      provider: winner?.providerId ?? null,
      account: winner?.accountId ?? null,
      model: winner?.upstreamModel ?? null,
      reason: selection.reason,
    },
    error: result.error ?? null,
    live,
  };
}

/** Called from the routing preview and the executor: an alias may resolve to a saved workflow. */
export async function workflowPlanForAlias(
  env: Env,
  requestedModel: string,
): Promise<{ workflow: WorkflowView; plan: WorkflowPlan; candidates: ReturnType<typeof buildCandidates> } | null> {
  const workflow = await getActiveWorkflowForAlias(env.DB, requestedModel);
  if (!workflow) return null;
  const { candidates } = await candidatesFor(env, requestedModel);
  const result = interpretWorkflow(workflow.graph, { requestedModel, candidates, streaming: false });
  return { workflow, plan: result.plan, candidates: result.pool };
}

export async function handleWorkflowRoutes(
  env: Env,
  ctx: RequestContext,
  path: string,
): Promise<Response | null> {
  const method = ctx.request.method;

  if (path === "/admin/api/workflows" && method === "GET") {
    await requireAdmin(env, ctx.request);
    const workflows = await listWorkflows(env.DB);
    const owners = await aliasOwners(env.DB);
    return json({
      workflows,
      templates: WORKFLOW_TEMPLATES.map((template) => ({
        id: template.id,
        name: template.name,
        summary: template.summary,
        aliases: template.aliases,
        nodeCount: template.graph.nodes.length,
      })),
      aliasOwners: Object.fromEntries(owners),
    });
  }

  if (path === "/admin/api/workflows" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const name = requireString(body.name, "name", { min: 1, max: 120 });
    const graph = readGraph(body);
    const aliases = readAliases(body.aliases);
    const workflow = await createWorkflow(env.DB, {
      name,
      description: optionalString(body.description, "description", 500) ?? null,
      status: "draft",
      graph,
      schemaVersion: WORKFLOW_SCHEMA_VERSION,
    });
    const { accepted } = await assignableAliases(env, aliases, workflow.id);
    if (accepted.length > 0) await setWorkflowAliases(env.DB, workflow.id, accepted);
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.created", target: name, detail: {} });
    return json({ workflow: await getWorkflow(env.DB, workflow.id) }, 201);
  }

  if (path === "/admin/api/workflows/import" && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const document = asObject(body.document ?? body);
    const graph = readGraph({ graph: document.graph });
    const name = requireString(document.name ?? "Imported workflow", "name", { min: 1, max: 120 });
    const workflow = await createWorkflow(env.DB, {
      name: `${name.slice(0, 110)}`.trim(),
      description: optionalString(document.description, "description", 500) ?? null,
      status: "draft",
      graph,
      schemaVersion: WORKFLOW_SCHEMA_VERSION,
    });
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.imported", target: name, detail: {} });
    return json({ workflow: await getWorkflow(env.DB, workflow.id) }, 201);
  }

  const templateId = /^\/admin\/api\/workflows\/templates\/([^/]+)$/.exec(path)?.[1];
  if (templateId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === templateId);
    if (!template) throw GatewayError.notFound("Template not found");
    const workflow = await createWorkflow(env.DB, {
      name: template.name,
      description: template.summary,
      status: "draft",
      graph: template.graph,
      schemaVersion: WORKFLOW_SCHEMA_VERSION,
    });
    const { accepted, skipped } = await assignableAliases(env, template.aliases, workflow.id);
    if (accepted.length > 0) await setWorkflowAliases(env.DB, workflow.id, accepted);
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.created", target: template.name, detail: { template: template.id } });
    return json({ workflow: await getWorkflow(env.DB, workflow.id), skippedAliases: skipped }, 201);
  }

  const id = workflowId(path);
  if (id && method === "GET") {
    await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, id);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    return json({ workflow, validation: validateWorkflowGraph(workflow.graph) });
  }

  if (id && method === "PATCH") {
    const admin = await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request));
    const existing = await getWorkflow(env.DB, id);
    if (!existing) throw GatewayError.notFound("Workflow not found");
    const graph = body.graph === undefined ? undefined : readGraph(body);
    const expected = optionalNumber(body.version, "version", 1);
    const version = await updateWorkflow(
      env.DB,
      id,
      {
        name: optionalString(body.name, "name", 120),
        description: body.description === null ? null : optionalString(body.description, "description", 500),
        graph,
        schemaVersion: WORKFLOW_SCHEMA_VERSION,
      },
      expected,
    );
    if (version === null) {
      throw GatewayError.conflict("This workflow changed elsewhere. Reload it before saving again.");
    }
    if (body.aliases !== undefined) await setWorkflowAliases(env.DB, id, readAliases(body.aliases));
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.updated", target: existing.name, detail: { version } });
    return json({ workflow: await getWorkflow(env.DB, id) });
  }

  if (id && method === "DELETE") {
    const admin = await requireAdmin(env, ctx.request);
    const existing = await getWorkflow(env.DB, id);
    if (!existing) throw GatewayError.notFound("Workflow not found");
    if (existing.aliases.length > 0) {
      throw GatewayError.conflict(
        `This workflow still answers ${existing.aliases.join(", ")}. Remove or move those aliases first.`,
      );
    }
    await deleteWorkflow(env.DB, id);
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.deleted", target: existing.name, detail: {} });
    return json({ ok: true });
  }

  const duplicateId = workflowId(path, "/duplicate");
  if (duplicateId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const existing = await getWorkflow(env.DB, duplicateId);
    if (!existing) throw GatewayError.notFound("Workflow not found");
    const copy = await createWorkflow(env.DB, {
      name: `${existing.name} copy`.slice(0, 120),
      description: existing.description,
      status: "draft",
      graph: existing.graph,
      schemaVersion: existing.schemaVersion,
    });
    return json({ workflow: copy }, 201);
  }

  const validateId = workflowId(path, "/validate");
  if (validateId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const body = asObject(await readJson(ctx.request).catch(() => ({})));
    const graph = body.graph === undefined ? (await getWorkflow(env.DB, validateId))?.graph : readGraph(body);
    if (!graph) throw GatewayError.notFound("Workflow not found");
    const validation = validateWorkflowGraph(graph);
    const { candidates } = await candidatesFor(env, "auto");
    const interpretation = interpretWorkflow(graph, { requestedModel: "auto", candidates });
    return json({
      validation,
      interpretation: {
        ok: interpretation.ok,
        candidates: interpretation.pool.length,
        steps: interpretation.trace,
        error: interpretation.error ?? null,
      },
    });
  }

  const testId = workflowId(path, "/test");
  if (testId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, testId);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    const body = asObject(await readJson(ctx.request).catch(() => ({})));
    const result = await runTest(env, workflow, body);
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "workflow.tested",
      target: workflow.name,
      detail: { ok: result.ok, consumesQuota: result.consumesQuota },
    });
    return json(result);
  }

  const activateId = workflowId(path, "/activate");
  if (activateId && method === "POST") {
    const admin = await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, activateId);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    const validation = validateWorkflowGraph(workflow.graph);
    if (!validation.ok) {
      throw GatewayError.badRequest(
        `Fix the graph before activating it: ${validation.issues
          .filter((issue) => issue.severity === "error")
          .map((issue) => issue.message)
          .join(" · ")}`,
      );
    }
    const { candidates } = await candidatesFor(env, "auto");
    const interpretation = interpretWorkflow(workflow.graph, { requestedModel: "auto", candidates });
    if (!interpretation.ok) {
      throw GatewayError.badRequest(
        `This workflow cannot produce a route: ${interpretation.error?.message ?? "unknown reason"}`,
      );
    }
    await setWorkflowStatus(env.DB, activateId, "active");
    await recordAudit(env.DB, { actor: admin.email, action: "workflow.activated", target: workflow.name, detail: {} });
    return json({ workflow: await getWorkflow(env.DB, activateId) });
  }

  const deactivateId = workflowId(path, "/deactivate");
  if (deactivateId && method === "POST") {
    await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, deactivateId);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    await setWorkflowStatus(env.DB, deactivateId, "disabled");
    return json({ workflow: await getWorkflow(env.DB, deactivateId) });
  }

  const aliasesId = workflowId(path, "/aliases");
  if (aliasesId && (method === "PUT" || method === "POST")) {
    const admin = await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, aliasesId);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    const body = asObject(await readJson(ctx.request));
    const aliases = readAliases(body.aliases);
    const owners = await aliasOwners(env.DB);
    for (const alias of aliases) {
      const owner = owners.get(alias);
      if (owner && owner !== aliasesId) {
        const other = await getWorkflow(env.DB, owner);
        throw GatewayError.conflict(
          `"${alias}" already answers through ${other?.name ?? "another workflow"}. Remove it there first.`,
        );
      }
    }
    await setWorkflowAliases(env.DB, aliasesId, aliases);
    await recordAudit(env.DB, {
      actor: admin.email,
      action: "workflow.aliases_updated",
      target: workflow.name,
      detail: { aliases },
    });
    return json({ workflow: await getWorkflow(env.DB, aliasesId) });
  }

  const executionsId = workflowId(path, "/executions");
  if (executionsId && method === "GET") {
    await requireAdmin(env, ctx.request);
    const rows = await listWorkflowExecutions(env.DB, executionsId, 20);
    return json({
      executions: rows.map((row) => ({
        id: row.id,
        version: row.workflow_version,
        status: row.status,
        provider: row.selected_provider,
        account: row.selected_account,
        model: row.selected_model,
        durationMs: row.duration_ms,
        errorCategory: row.error_category,
        createdAt: row.created_at,
        trace: row.execution_trace ? JSON.parse(row.execution_trace) : null,
      })),
    });
  }

  const exportId = workflowId(path, "/export");
  if (exportId && method === "GET") {
    await requireAdmin(env, ctx.request);
    const workflow = await getWorkflow(env.DB, exportId);
    if (!workflow) throw GatewayError.notFound("Workflow not found");
    // Only the graph and its metadata: no keys, no credentials, no account identifiers.
    return json(
      {
        schemaVersion: workflow.schemaVersion,
        name: workflow.name,
        description: workflow.description,
        graph: workflow.graph,
        exportedAt: new Date().toISOString(),
        engine: "glitchroute-workflow-v1",
      },
      200,
      { "content-disposition": `attachment; filename="${workflow.name.replace(/[^a-z0-9-]+/gi, "-").toLowerCase()}.json"` },
    );
  }

  return null;
}

export function workflowStatusOf(workflow: WorkflowView): WorkflowStatus {
  return workflow.status;
}
