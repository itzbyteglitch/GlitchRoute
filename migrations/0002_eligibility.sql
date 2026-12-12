-- Free-tier classification, per-account model policy and catalogue provenance.
-- All columns are additive with defaults, so an existing installation keeps routing as before.

ALTER TABLE models ADD COLUMN free_tier INTEGER;
ALTER TABLE models ADD COLUMN free_confidence TEXT NOT NULL DEFAULT 'unknown';
ALTER TABLE models ADD COLUMN free_reason TEXT;
ALTER TABLE models ADD COLUMN free_source TEXT;
ALTER TABLE models ADD COLUMN free_checked_at TEXT;
ALTER TABLE models ADD COLUMN pricing_known INTEGER NOT NULL DEFAULT 0;

ALTER TABLE provider_accounts ADD COLUMN model_mode TEXT NOT NULL DEFAULT 'all';
ALTER TABLE provider_accounts ADD COLUMN model_include TEXT;
ALTER TABLE provider_accounts ADD COLUMN model_exclude TEXT;
ALTER TABLE provider_accounts ADD COLUMN models_selected TEXT;

CREATE TABLE IF NOT EXISTS catalog_snapshots (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  version TEXT,
  fetched_at TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  model_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT
);
CREATE INDEX IF NOT EXISTS idx_catalog_snapshots_fetched ON catalog_snapshots(fetched_at);
