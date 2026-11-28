-- Monthly statements: a frozen, emailed record of each month of a company's books. Safe to run more than once.
CREATE TABLE IF NOT EXISTS app_monthly_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  period text NOT NULL,
  figures jsonb NOT NULL,
  figures_hash text NOT NULL,
  origin text NOT NULL DEFAULT 'scheduled',
  generated_by_user_id text,
  deliveries jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_monthly_statements_workspace_period_unique UNIQUE (workspace_id, period),
  CONSTRAINT app_monthly_statements_period_check CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT app_monthly_statements_origin_check CHECK (origin IN ('scheduled', 'manual'))
);

CREATE TABLE IF NOT EXISTS app_statement_settings (
  workspace_id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  send_day integer NOT NULL DEFAULT 1,
  extra_recipients jsonb NOT NULL DEFAULT '[]'::jsonb,
  pdf_password_enc text,
  updated_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_statement_settings_day_check CHECK (send_day BETWEEN 1 AND 28)
);

-- Personal monthly statements (a person's own money, for the Personal Wealth Hub).
CREATE TABLE IF NOT EXISTS app_personal_statements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  period text NOT NULL,
  figures jsonb NOT NULL,
  figures_hash text NOT NULL,
  origin text NOT NULL DEFAULT 'scheduled',
  deliveries jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_personal_statements_user_period_unique UNIQUE (user_id, period),
  CONSTRAINT app_personal_statements_period_check CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  CONSTRAINT app_personal_statements_origin_check CHECK (origin IN ('scheduled', 'manual'))
);

CREATE TABLE IF NOT EXISTS app_personal_statement_settings (
  user_id uuid PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  send_day integer NOT NULL DEFAULT 1,
  extra_recipients jsonb NOT NULL DEFAULT '[]'::jsonb,
  pdf_password_enc text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_personal_statement_settings_day_check CHECK (send_day BETWEEN 1 AND 28)
);
