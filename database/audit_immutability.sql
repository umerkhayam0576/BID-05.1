-- The audit trail is append-only. Even someone with direct database access through the application's own role
-- cannot change or remove an event: UPDATE, DELETE and TRUNCATE are refused. Idempotent: safe to run again.
-- Applied by `npm run db:init` and by the test harness. On an existing database run it once, after a backup:
--   psql "$DATABASE_URL" -f database/audit_immutability.sql
CREATE OR REPLACE FUNCTION app_audit_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The audit log is append-only: % is not allowed', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_audit_logs_no_change ON app_audit_logs;
CREATE TRIGGER app_audit_logs_no_change BEFORE UPDATE OR DELETE ON app_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_audit_block_change();
DROP TRIGGER IF EXISTS app_audit_logs_no_truncate ON app_audit_logs;
CREATE TRIGGER app_audit_logs_no_truncate BEFORE TRUNCATE ON app_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION app_audit_block_change();

DROP TRIGGER IF EXISTS app_legal_document_audit_logs_no_change ON app_legal_document_audit_logs;
CREATE TRIGGER app_legal_document_audit_logs_no_change BEFORE UPDATE OR DELETE ON app_legal_document_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_audit_block_change();
