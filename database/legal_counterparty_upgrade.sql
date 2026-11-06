-- Who a legal document is with (or who issued it), shown in the documents list.
ALTER TABLE app_legal_documents ADD COLUMN IF NOT EXISTS counterparty text;
