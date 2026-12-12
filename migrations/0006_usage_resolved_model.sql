-- Analytics must report the model that answered, not the alias the client asked for.
-- `model` keeps the requested label (auto, free, an alias); `resolved_model` records the
-- upstream model id. The natural key grows by one column so both dimensions stay exact.
CREATE TABLE usage_summaries_next (
  id TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  key_id TEXT,
  provider_id TEXT,
  model TEXT,
  resolved_model TEXT,
  requests INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  failures INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms_total INTEGER NOT NULL DEFAULT 0,
  UNIQUE (day, key_id, provider_id, model, resolved_model)
);

INSERT INTO usage_summaries_next (
  id, day, key_id, provider_id, model, resolved_model, requests, successes, failures,
  prompt_tokens, completion_tokens, total_tokens, latency_ms_total
)
SELECT id, day, key_id, provider_id, model, NULL, requests, successes, failures,
       prompt_tokens, completion_tokens, total_tokens, latency_ms_total
FROM usage_summaries;

DROP TABLE usage_summaries;
ALTER TABLE usage_summaries_next RENAME TO usage_summaries;

CREATE INDEX IF NOT EXISTS idx_usage_summaries_day ON usage_summaries(day);
CREATE INDEX IF NOT EXISTS idx_usage_summaries_resolved ON usage_summaries(day, resolved_model);
