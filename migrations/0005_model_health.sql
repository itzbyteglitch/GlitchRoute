-- Per-model health. A model an account cannot serve (licence gate, unknown id, permission) never
-- heals by retrying, so remember it and stop spending an attempt on it on every request.
CREATE TABLE IF NOT EXISTS model_health (
  provider_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  last_error TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  blocked_until INTEGER,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (provider_id, account_id, model_id)
);

CREATE INDEX IF NOT EXISTS idx_model_health_blocked ON model_health(blocked_until);
