-- Platform announcements: notices the platform sends to companies. Safe to run more than once.
CREATE TABLE IF NOT EXISTS app_platform_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  body text NOT NULL,
  scope text NOT NULL,
  workspace_id uuid,
  audience text NOT NULL,
  send_email boolean NOT NULL DEFAULT false,
  created_by_user_id text NOT NULL,
  company_count integer NOT NULL DEFAULT 0,
  recipient_count integer NOT NULL DEFAULT 0,
  email_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_platform_announcements_scope_check CHECK (scope IN ('all', 'company')),
  CONSTRAINT app_platform_announcements_audience_check CHECK (audience IN ('owners', 'staff'))
);
CREATE INDEX IF NOT EXISTS app_platform_announcements_created_idx ON app_platform_announcements (created_at);
