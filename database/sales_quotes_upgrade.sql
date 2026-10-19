-- Apply to an existing BidExact database after taking a backup.
-- Fresh databases receive these objects from database/schema.sql.
CREATE TABLE IF NOT EXISTS app_sales_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  workspace_id uuid NOT NULL,
  lead_id uuid NOT NULL,
  client_id uuid,
  project_id uuid,
  quote_number text NOT NULL,
  title text NOT NULL,
  client_email text NOT NULL,
  currency text NOT NULL,
  status text DEFAULT 'draft' NOT NULL,
  valid_until date,
  subtotal numeric(14, 2) DEFAULT '0' NOT NULL,
  notes text,
  created_by_user_id text NOT NULL,
  submitted_at timestamp with time zone,
  approved_by_user_id text,
  approved_at timestamp with time zone,
  review_note text,
  sent_at timestamp with time zone,
  accepted_by_user_id text,
  accepted_at timestamp with time zone,
  client_response_note text,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  updated_at timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT app_sales_quotes_workspace_number_unique UNIQUE(workspace_id, quote_number),
  CONSTRAINT app_sales_quotes_status_check
    CHECK (status IN ('draft', 'pending_approval', 'changes_requested', 'approved', 'sent', 'accepted', 'declined', 'converted', 'void')),
  CONSTRAINT app_sales_quotes_subtotal_check CHECK (subtotal >= 0),
  CONSTRAINT app_sales_quotes_currency_check CHECK (currency ~ '^[A-Z]{3}$')
);

CREATE TABLE IF NOT EXISTS app_sales_quote_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  workspace_id uuid NOT NULL,
  quote_id uuid NOT NULL,
  description text NOT NULL,
  quantity numeric(10, 2) NOT NULL,
  unit_price numeric(14, 2) NOT NULL,
  amount numeric(14, 2) NOT NULL,
  sort_order integer DEFAULT 0 NOT NULL,
  CONSTRAINT app_sales_quote_items_quantity_check CHECK (quantity > 0),
  CONSTRAINT app_sales_quote_items_unit_price_check CHECK (unit_price >= 0),
  CONSTRAINT app_sales_quote_items_amount_check CHECK (amount >= 0)
);

CREATE INDEX IF NOT EXISTS app_sales_quote_items_quote_idx
  ON app_sales_quote_items USING btree (workspace_id, quote_id, sort_order);

INSERT INTO app_permissions (name, code, module, description)
VALUES ('Approve Sales Quotations', 'sales.quotes.approve', 'Sales', 'Approve quotations before they can be sent to a client.')
ON CONFLICT (code) DO NOTHING;

INSERT INTO app_role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM app_roles r
JOIN app_permissions p ON p.code = 'sales.quotes.approve'
WHERE r.workspace_id IS NOT NULL
  AND r.status = 'active'
  AND r.code IN ('OWNER', 'ADMIN')
ON CONFLICT (role_id, permission_id) DO NOTHING;
