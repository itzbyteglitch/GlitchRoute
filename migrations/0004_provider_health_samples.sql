-- Rolling reliability signals so routing can prefer accounts that actually work.
ALTER TABLE provider_health ADD COLUMN success_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_health ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE provider_health ADD COLUMN latency_ewma_ms REAL;
