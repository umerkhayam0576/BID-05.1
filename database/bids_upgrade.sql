-- Bid tracker and the RFIs raised while estimating a bid.
CREATE TABLE IF NOT EXISTS app_bids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  bid_number integer NOT NULL,
  title text NOT NULL,
  division_scope text,
  client_name text NOT NULL,
  amount numeric(14, 2) NOT NULL,
  currency text NOT NULL DEFAULT 'USD',
  due_date date,
  status text NOT NULL DEFAULT 'active',
  win_percent integer NOT NULL DEFAULT 50,
  takeoff_progress integer NOT NULL DEFAULT 0,
  rfi_blocker text,
  spec_validated boolean NOT NULL DEFAULT false,
  estimator text,
  notes text,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_bids_workspace_number_unique UNIQUE (workspace_id, bid_number),
  CONSTRAINT app_bids_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT app_bids_title_check CHECK (length(trim(title)) BETWEEN 1 AND 200),
  CONSTRAINT app_bids_amount_check CHECK (amount >= 0),
  CONSTRAINT app_bids_status_check CHECK (status IN ('active', 'submitted', 'under_review', 'awarded', 'lost')),
  CONSTRAINT app_bids_win_check CHECK (win_percent BETWEEN 0 AND 100),
  CONSTRAINT app_bids_takeoff_check CHECK (takeoff_progress BETWEEN 0 AND 100)
);

CREATE INDEX IF NOT EXISTS app_bids_workspace_idx ON app_bids (workspace_id, status);

CREATE TABLE IF NOT EXISTS app_bid_rfis (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  rfi_number integer NOT NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  client_name text NOT NULL,
  project_name text NOT NULL,
  assigned_to text,
  priority text NOT NULL DEFAULT 'medium',
  status text NOT NULL DEFAULT 'awaiting_response',
  csi_division text,
  delta_cost numeric(14, 2) NOT NULL DEFAULT 0,
  delta_tonnage numeric(12, 2) NOT NULL DEFAULT 0,
  due_date date,
  linked_bid_id uuid,
  resolved_note text,
  resolved_at timestamptz,
  delta_applied_at timestamptz,
  created_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_bid_rfis_workspace_number_unique UNIQUE (workspace_id, rfi_number),
  CONSTRAINT app_bid_rfis_linked_bid_fk FOREIGN KEY (linked_bid_id) REFERENCES app_bids (id) ON DELETE SET NULL,
  CONSTRAINT app_bid_rfis_title_check CHECK (length(trim(title)) BETWEEN 1 AND 200),
  CONSTRAINT app_bid_rfis_priority_check CHECK (priority IN ('critical', 'high', 'medium', 'low')),
  CONSTRAINT app_bid_rfis_status_check CHECK (status IN ('awaiting_response', 'draft_ready', 'under_review', 'resolved'))
);

CREATE INDEX IF NOT EXISTS app_bid_rfis_workspace_idx ON app_bid_rfis (workspace_id, status);
