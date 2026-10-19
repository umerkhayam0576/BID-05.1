-- Link company invoices to accepted project deliverables and prevent duplicate billing.
ALTER TABLE app_finance_invoices
  ADD COLUMN IF NOT EXISTS source_deliverable_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'app_finance_invoices'::regclass
      AND conname = 'app_finance_invoices_workspace_deliverable_unique'
  ) THEN
    ALTER TABLE app_finance_invoices
      ADD CONSTRAINT app_finance_invoices_workspace_deliverable_unique
      UNIQUE (workspace_id, source_deliverable_id);
  END IF;
END
$$;
