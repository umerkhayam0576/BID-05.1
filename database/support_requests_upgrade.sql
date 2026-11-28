-- Support requests: help requests from a company to the platform, and the conversation about each. Safe to run more than once.
CREATE TABLE IF NOT EXISTS app_support_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  created_by_user_id text NOT NULL,
  subject text NOT NULL,
  category text NOT NULL DEFAULT 'question',
  status text NOT NULL DEFAULT 'open',
  last_message_at timestamptz NOT NULL DEFAULT now(),
  company_unread boolean NOT NULL DEFAULT false,
  platform_unread boolean NOT NULL DEFAULT true,
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_support_tickets_status_check CHECK (status IN ('open', 'answered', 'closed')),
  CONSTRAINT app_support_tickets_category_check CHECK (category IN ('question', 'problem', 'billing', 'other'))
);
CREATE INDEX IF NOT EXISTS app_support_tickets_workspace_idx ON app_support_tickets (workspace_id, status);
CREATE INDEX IF NOT EXISTS app_support_tickets_status_idx ON app_support_tickets (status, last_message_at);

CREATE TABLE IF NOT EXISTS app_support_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  author_user_id text NOT NULL,
  author_kind text NOT NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_support_messages_kind_check CHECK (author_kind IN ('company', 'platform'))
);
CREATE INDEX IF NOT EXISTS app_support_messages_ticket_idx ON app_support_messages (ticket_id, created_at);
