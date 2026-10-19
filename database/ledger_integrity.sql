-- Double-entry ledger integrity, enforced by the database itself. Idempotent: safe to run again.
-- Applied by `npm run db:init` and by the test harness. On an existing database run it once, after a backup:
--   psql "$DATABASE_URL" -f database/ledger_integrity.sql
--
--  1. A journal entry must have at least two lines, its debits must equal its credits to the cent, every line's account must belong to the
--     same company and be in the entry's currency. Checked when the transaction commits, so all lines can be inserted together.
--  2. Journal entries and lines can never be changed, deleted or truncated. A mistake is corrected by a reversing entry.
CREATE OR REPLACE FUNCTION app_ledger_check_entry() RETURNS trigger AS $$
DECLARE
  eid uuid;
  ecur text;
  ews uuid;
  d numeric;
  c numeric;
  n integer;
  bad integer;
BEGIN
  IF TG_TABLE_NAME = 'app_journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT currency, workspace_id INTO ecur, ews FROM app_journal_entries WHERE id = eid;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) INTO d, c, n FROM app_journal_lines WHERE entry_id = eid;
  IF n < 2 THEN
    RAISE EXCEPTION 'A journal entry needs at least two lines' USING ERRCODE = '23514';
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'Journal entry is not balanced: debits % and credits % differ', d, c USING ERRCODE = '23514';
  END IF;
  SELECT count(*) INTO bad FROM app_journal_lines l
    LEFT JOIN app_ledger_accounts a ON a.id = l.account_id
    WHERE l.entry_id = eid AND (a.id IS NULL OR a.currency <> ecur OR a.workspace_id <> ews OR l.workspace_id <> ews);
  IF bad > 0 THEN
    RAISE EXCEPTION 'Every line must use an account of the same company and in the entry currency (%)', ecur USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_journal_lines_balanced ON app_journal_lines;
CREATE CONSTRAINT TRIGGER app_journal_lines_balanced AFTER INSERT ON app_journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_ledger_check_entry();
DROP TRIGGER IF EXISTS app_journal_entries_balanced ON app_journal_entries;
CREATE CONSTRAINT TRIGGER app_journal_entries_balanced AFTER INSERT ON app_journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_ledger_check_entry();

CREATE OR REPLACE FUNCTION app_ledger_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The ledger is append-only: % is not allowed. Correct a mistake with a reversing entry.', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_journal_entries_no_change ON app_journal_entries;
CREATE TRIGGER app_journal_entries_no_change BEFORE UPDATE OR DELETE ON app_journal_entries
  FOR EACH ROW EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_lines_no_change ON app_journal_lines;
CREATE TRIGGER app_journal_lines_no_change BEFORE UPDATE OR DELETE ON app_journal_lines
  FOR EACH ROW EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_entries_no_truncate ON app_journal_entries;
CREATE TRIGGER app_journal_entries_no_truncate BEFORE TRUNCATE ON app_journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_lines_no_truncate ON app_journal_lines;
CREATE TRIGGER app_journal_lines_no_truncate BEFORE TRUNCATE ON app_journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_ledger_block_change();
