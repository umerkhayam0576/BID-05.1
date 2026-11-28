-- Automatic backups: one row per backup attempt (status and sizes only). Safe to run more than once.
CREATE TABLE IF NOT EXISTS app_backup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  trigger text NOT NULL DEFAULT 'scheduled',
  triggered_by_user_id text,
  status text NOT NULL DEFAULT 'running',
  folder text,
  artifacts jsonb NOT NULL DEFAULT '[]'::jsonb,
  encrypted boolean NOT NULL DEFAULT false,
  verified boolean NOT NULL DEFAULT false,
  copy_status text NOT NULL DEFAULT 'none',
  error text,
  purged_at timestamptz,
  CONSTRAINT app_backup_runs_status_check CHECK (status IN ('running', 'succeeded', 'failed')),
  CONSTRAINT app_backup_runs_trigger_check CHECK (trigger IN ('scheduled', 'manual')),
  CONSTRAINT app_backup_runs_copy_check CHECK (copy_status IN ('none', 'ok', 'failed'))
);
CREATE INDEX IF NOT EXISTS app_backup_runs_started_idx ON app_backup_runs (started_at);
-- Only one backup can be running at a time, however many tried to start together.
CREATE UNIQUE INDEX IF NOT EXISTS app_backup_runs_one_running_idx ON app_backup_runs (status) WHERE status = 'running';
