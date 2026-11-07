-- Platform administration: a platform role on users, and the operators' own append-only audit trail.
-- Safe to run more than once. On an existing database, run this, then database/audit_immutability.sql (adds the append-only triggers).
ALTER TABLE app_users ADD COLUMN IF NOT EXISTS platform_role text;
ALTER TABLE app_users DROP CONSTRAINT IF EXISTS app_users_platform_role_check;
ALTER TABLE app_users ADD CONSTRAINT app_users_platform_role_check CHECK (platform_role IS NULL OR platform_role IN ('platform_admin', 'platform_support'));

CREATE TABLE IF NOT EXISTS app_platform_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sequence integer NOT NULL,
  prev_hash text,
  event_hash text NOT NULL,
  actor_user_id uuid,
  actor_role text,
  action text NOT NULL,
  target_type text,
  target_id text,
  details jsonb,
  reason text,
  source text NOT NULL DEFAULT 'human',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_platform_audit_logs_sequence_unique UNIQUE (sequence),
  CONSTRAINT app_platform_audit_logs_source_check CHECK (source IN ('human', 'cli'))
);

-- Company approval. Companies that already exist stay 'active'; only companies registered from now on can start 'pending'.
ALTER TABLE app_workspaces ADD COLUMN IF NOT EXISTS status_reason text;
ALTER TABLE app_workspaces ADD COLUMN IF NOT EXISTS status_changed_at timestamptz;
ALTER TABLE app_workspaces ADD COLUMN IF NOT EXISTS status_changed_by_user_id text;
ALTER TABLE app_workspaces DROP CONSTRAINT IF EXISTS app_workspaces_status_check;
ALTER TABLE app_workspaces ADD CONSTRAINT app_workspaces_status_check CHECK (status IN ('pending', 'active', 'suspended', 'rejected'));

-- Settings of the platform as a whole, such as whether new companies need approval (registration_mode: approval | open).
CREATE TABLE IF NOT EXISTS app_platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- What BidExact charges companies (recorded by the platform; no card is charged from here).
CREATE TABLE IF NOT EXISTS app_platform_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL,
  name text NOT NULL,
  description text,
  price_amount numeric(12,2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  billing_interval text NOT NULL DEFAULT 'month',
  seat_limit integer,
  status text NOT NULL DEFAULT 'active',
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_platform_plans_code_unique UNIQUE (code),
  CONSTRAINT app_platform_plans_interval_check CHECK (billing_interval IN ('month', 'year')),
  CONSTRAINT app_platform_plans_status_check CHECK (status IN ('active', 'retired')),
  CONSTRAINT app_platform_plans_price_check CHECK (price_amount >= 0)
);

CREATE TABLE IF NOT EXISTS app_company_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active',
  price_amount numeric(12,2) NOT NULL,
  currency text NOT NULL,
  billing_interval text NOT NULL,
  started_on date NOT NULL,
  trial_ends_on date,
  renews_on date,
  cancelled_on date,
  note text,
  updated_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_company_subscriptions_workspace_unique UNIQUE (workspace_id),
  CONSTRAINT app_company_subscriptions_status_check CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  CONSTRAINT app_company_subscriptions_interval_check CHECK (billing_interval IN ('month', 'year')),
  CONSTRAINT app_company_subscriptions_price_check CHECK (price_amount >= 0)
);

-- What platform staff are told is happening across companies (a company registered, someone joined or was hired, someone left).
CREATE TABLE IF NOT EXISTS app_platform_feed (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL,
  workspace_id uuid,
  company_name text,
  title text NOT NULL,
  body text,
  details jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_platform_feed_created_idx ON app_platform_feed (created_at);
CREATE INDEX IF NOT EXISTS app_platform_feed_workspace_idx ON app_platform_feed (workspace_id);

CREATE TABLE IF NOT EXISTS app_platform_staff_state (
  user_id uuid PRIMARY KEY,
  feed_seen_at timestamptz NOT NULL DEFAULT now()
);
