-- Company data export and deletion. Safe to run more than once.
ALTER TABLE app_workspaces DROP CONSTRAINT IF EXISTS app_workspaces_status_check;
ALTER TABLE app_workspaces ADD CONSTRAINT app_workspaces_status_check CHECK (status IN ('pending', 'active', 'suspended', 'rejected', 'deleted'));

CREATE TABLE IF NOT EXISTS app_company_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  requested_by_user_id text NOT NULL,
  status text NOT NULL DEFAULT 'working',
  file_name text,
  bytes numeric(16,0),
  sha256 text,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  finished_at timestamptz,
  expires_at timestamptz,
  downloaded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_company_exports_status_check CHECK (status IN ('working', 'ready', 'failed', 'expired'))
);
CREATE INDEX IF NOT EXISTS app_company_exports_workspace_idx ON app_company_exports (workspace_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS app_company_exports_one_working_idx ON app_company_exports (workspace_id) WHERE status = 'working';

CREATE TABLE IF NOT EXISTS app_company_deletions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  company_name text NOT NULL,
  requested_by_user_id text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  scheduled_for timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  reason text,
  on_hold boolean NOT NULL DEFAULT false,
  hold_reason text,
  hold_by_user_id text,
  reminder_sent_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by_user_id text,
  executed_at timestamptz,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  CONSTRAINT app_company_deletions_status_check CHECK (status IN ('pending', 'cancelled', 'executed', 'failed'))
);
CREATE INDEX IF NOT EXISTS app_company_deletions_workspace_idx ON app_company_deletions (workspace_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS app_company_deletions_one_pending_idx ON app_company_deletions (workspace_id) WHERE status = 'pending';
