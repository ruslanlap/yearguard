CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS installations (
  id BIGINT PRIMARY KEY,
  account_id BIGINT NOT NULL,
  account_login TEXT NOT NULL,
  account_type TEXT NOT NULL,
  target_selection TEXT NOT NULL DEFAULT 'all',
  plan_tier TEXT NOT NULL DEFAULT 'free',
  suspended_at TIMESTAMPTZ,
  uninstalled_at TIMESTAMPTZ,
  last_swept_year INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS repositories (
  id BIGINT PRIMARY KEY,
  installation_id BIGINT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  owner TEXT NOT NULL,
  name TEXT NOT NULL,
  full_name TEXT NOT NULL,
  default_branch TEXT NOT NULL DEFAULT 'main',
  is_private BOOLEAN NOT NULL DEFAULT FALSE,
  is_fork BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_checked_year INTEGER,
  last_checked_at TIMESTAMPTZ,
  last_updated_year INTEGER,
  last_pr_number INTEGER,
  last_pr_url TEXT,
  last_status TEXT,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_repos_installation_active
  ON repositories(installation_id, active);

CREATE INDEX IF NOT EXISTS idx_repos_sweep_candidates
  ON repositories(id)
  WHERE active = TRUE AND is_archived = FALSE;

CREATE INDEX IF NOT EXISTS idx_repos_last_checked_year
  ON repositories(last_checked_year, id)
  WHERE active = TRUE;

CREATE TABLE IF NOT EXISTS sweep_runs (
  id BIGSERIAL PRIMARY KEY,
  target_year INTEGER NOT NULL,
  triggered_by TEXT NOT NULL,
  status TEXT NOT NULL,
  total_repos INTEGER NOT NULL DEFAULT 0,
  processed_repos INTEGER NOT NULL DEFAULT 0,
  updated_repos INTEGER NOT NULL DEFAULT 0,
  failed_repos INTEGER NOT NULL DEFAULT 0,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_received_at
  ON webhook_deliveries(received_at);
