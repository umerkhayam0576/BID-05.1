-- Billing for companies: what the platform invoices each company for its plan. Safe to run more than once.
CREATE TABLE IF NOT EXISTS app_platform_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  subscription_id uuid,
  invoice_number text NOT NULL,
  plan_name text NOT NULL,
  period_start date NOT NULL,
  period_end date NOT NULL,
  amount numeric(12,2) NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'open',
  issued_on date NOT NULL,
  due_on date NOT NULL,
  paid_on date,
  payment_method text,
  payment_reference text,
  void_reason text,
  last_sent_at timestamptz,
  created_by_user_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_platform_invoices_number_unique UNIQUE (invoice_number),
  CONSTRAINT app_platform_invoices_status_check CHECK (status IN ('open', 'paid', 'void')),
  CONSTRAINT app_platform_invoices_amount_check CHECK (amount >= 0),
  CONSTRAINT app_platform_invoices_period_check CHECK (period_end >= period_start),
  CONSTRAINT app_platform_invoices_currency_check CHECK (currency ~ '^[A-Z]{3}$')
);
CREATE INDEX IF NOT EXISTS app_platform_invoices_workspace_idx ON app_platform_invoices (workspace_id, status);
-- A cancelled invoice frees its period, so it can be invoiced again.
CREATE UNIQUE INDEX IF NOT EXISTS app_platform_invoices_period_unique ON app_platform_invoices (workspace_id, period_start) WHERE status <> 'void';
