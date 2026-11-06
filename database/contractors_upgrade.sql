-- Contractors and the invoices they send the company.
CREATE TABLE IF NOT EXISTS app_contractors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  name text NOT NULL,
  discipline text NOT NULL DEFAULT '',
  active_project text,
  email text,
  phone text,
  hourly_rate numeric(14, 2) NOT NULL DEFAULT 0,
  currency text NOT NULL DEFAULT 'USD',
  tax_form_status text NOT NULL DEFAULT 'missing',
  tax_form_expires_on date,
  status text NOT NULL DEFAULT 'active',
  notes text,
  created_by_user_id text NOT NULL,
  updated_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_contractors_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT app_contractors_name_check CHECK (length(trim(name)) BETWEEN 1 AND 160),
  CONSTRAINT app_contractors_rate_check CHECK (hourly_rate >= 0),
  CONSTRAINT app_contractors_tax_form_check CHECK (tax_form_status IN ('missing', 'received', 'expired')),
  CONSTRAINT app_contractors_status_check CHECK (status IN ('active', 'ended'))
);

CREATE INDEX IF NOT EXISTS app_contractors_workspace_idx
  ON app_contractors (workspace_id, status);

CREATE TABLE IF NOT EXISTS app_contractor_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  contractor_id uuid NOT NULL,
  project_id uuid,
  invoice_number text,
  description text NOT NULL DEFAULT '',
  hours numeric(10, 2) NOT NULL DEFAULT 0,
  amount numeric(14, 2) NOT NULL,
  currency text NOT NULL,
  invoice_date date NOT NULL,
  status text NOT NULL DEFAULT 'submitted',
  approved_by_user_id text,
  paid_at timestamptz,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_contractor_invoices_workspace_contractor_fk
    FOREIGN KEY (contractor_id, workspace_id)
    REFERENCES app_contractors (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT app_contractor_invoices_amount_check CHECK (amount > 0),
  CONSTRAINT app_contractor_invoices_hours_check CHECK (hours >= 0),
  CONSTRAINT app_contractor_invoices_status_check CHECK (status IN ('submitted', 'approved', 'paid', 'rejected'))
);

CREATE INDEX IF NOT EXISTS app_contractor_invoices_workspace_idx
  ON app_contractor_invoices (workspace_id, status, invoice_date);
CREATE INDEX IF NOT EXISTS app_contractor_invoices_contractor_idx
  ON app_contractor_invoices (contractor_id, invoice_date);

ALTER TABLE app_contractors ADD COLUMN IF NOT EXISTS active_project text;
