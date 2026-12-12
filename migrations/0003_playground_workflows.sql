-- Playground credentials and endpoints, plus visual routing workflows.
-- Additive only: existing keys, providers and routing policies keep working.

-- Exactly one row ('default') points at the key the playground uses. The row is claimed with an
-- INSERT .. ON CONFLICT DO NOTHING, so concurrent bootstraps cannot create two keys.
CREATE TABLE IF NOT EXISTS playground_key (
  id TEXT PRIMARY KEY,
  api_key_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  rotated_at TEXT
);

CREATE TABLE IF NOT EXISTS playground_endpoints (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'openai',
  default_model TEXT,
  headers TEXT,
  credential_ciphertext TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_tested_at TEXT,
  last_test_status TEXT
);

CREATE TABLE IF NOT EXISTS routing_workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'draft',
  is_default INTEGER NOT NULL DEFAULT 0,
  graph_json TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_tested_at TEXT,
  last_test_status TEXT
);
CREATE INDEX IF NOT EXISTS idx_routing_workflows_status ON routing_workflows(status);

-- An alias is what a client sends as `model`. One workflow may answer several aliases.
CREATE TABLE IF NOT EXISTS routing_workflow_aliases (
  alias TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routing_workflow_aliases_workflow ON routing_workflow_aliases(workflow_id);

CREATE TABLE IF NOT EXISTS routing_workflow_versions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  graph_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routing_workflow_versions_workflow
  ON routing_workflow_versions(workflow_id, version);

CREATE TABLE IF NOT EXISTS routing_workflow_executions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  status TEXT NOT NULL,
  selected_provider TEXT,
  selected_account TEXT,
  selected_model TEXT,
  execution_trace TEXT,
  duration_ms INTEGER,
  error_category TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_routing_workflow_executions_workflow
  ON routing_workflow_executions(workflow_id, created_at);
