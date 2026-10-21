import { readFileSync } from 'node:fs'
import path from 'node:path'
import { Client } from 'pg'
import { describe, expect, it } from 'vitest'
import { assertTestDatabase } from './fixtures'

/**
 * database/leads_telephony_upgrade.sql is what an operator runs on an EXISTING database. It must work on a
 * database that predates these features, and be safe to run again. This test recreates that older state
 * (lead contact columns and the new tables missing), applies the script, and checks the result.
 */
const indexesOf = (result: { rows: Array<{ indexname: string }> }) => result.rows.map((r) => r.indexname)

describe('existing-database upgrade script', () => {
  it('upgrades an older database and can be run again without error or data loss', async () => {
    assertTestDatabase()
    const script = readFileSync(path.join(process.cwd(), 'database', 'leads_telephony_upgrade.sql'), 'utf8')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    const NEW_TABLES = [
      'app_project_rfis', 'app_notification_preferences', 'app_bank_links', 'app_connected_accounts', 'app_oauth_states', 'app_mobile_sessions', 'app_mobile_devices', 'app_contracts', 'app_reserve_funds', 'app_reserve_drawdowns',
      'app_sales_lead_ownership_events', 'app_commission_policies', 'app_client_acquisitions', 'app_commissions', 'app_commission_events',
      'app_telephony_calls', 'app_telephony_connections', 'app_telephony_do_not_call', 'app_telephony_webhook_events',
      'app_project_settings', 'app_project_events', 'app_time_entries', 'app_jobs', 'app_scheduler_runs',
      'app_qa_templates', 'app_deliverable_reviews', 'app_deliverable_defects', 'app_deliveries', 'app_delivery_events', 'app_approval_policies', 'app_approval_requests', 'app_approval_decisions', 'app_approval_delegations', 'app_approval_absences', 'app_charity_requests', 'app_charity_mandates', 'app_charity_payments', 'app_company_loan_installments', 'app_company_loan_restructures', 'app_ledger_accounts', 'app_journal_entries', 'app_journal_lines', 'app_budgets', 'app_budget_changes', 'app_payment_requests', 'app_distributions', 'app_distribution_lines', 'app_support_access_grants', 'app_security_events', 'app_expense_receipts', 'app_hr_leave_policies', 'app_hr_advances', 'app_hr_payroll_deductions', 'app_hr_offboardings', 'app_project_templates', 'app_services', 'app_service_categories', 'app_payment_connections', 'app_payment_movements',
    ]
    try {
      // Put the database back into its "before" state.
      for (const table of NEW_TABLES) await client.query(`drop table if exists "${table}" cascade`)
      await client.query(`alter table app_hr_payroll_items drop column if exists deduction_amount`)
      await client.query(`alter table app_sales_leads drop column if exists email, drop column if exists phone, drop column if exists website,
        drop column if exists created_by_user_id, drop column if exists merged_into_lead_id, drop column if exists merged_at`)
      await client.query(`drop index if exists app_workspace_invitations_client_idx`)
      await client.query(`alter table app_workspace_invitations drop column if exists client_id, drop column if exists project_ids`)
      await client.query(`drop trigger if exists app_audit_logs_no_change on app_audit_logs`)
      await client.query(`alter table app_audit_logs drop constraint if exists app_audit_logs_workspace_sequence_unique, drop constraint if exists app_audit_logs_source_check, drop column if exists sequence, drop column if exists prev_hash, drop column if exists event_hash, drop column if exists actor_role, drop column if exists correlation_id, drop column if exists source, drop column if exists reason`)
      await client.query(`alter table if exists app_approval_policies drop constraint if exists app_approval_policies_limits_currency_check, drop constraint if exists app_approval_policies_currency_check, drop column if exists currency`)
      await client.query(`alter table app_company_loans drop column if exists currency`)
      await client.query(`alter table app_company_loan_applications drop column if exists currency`)
      await client.query(`alter table app_company_loan_payments drop constraint if exists app_company_loan_payments_idempotency_unique, drop column if exists idempotency_key`)
      await client.query(`drop index if exists app_entity_invitations_pending_unique`)
      await client.query(`alter table app_entity_invitations drop constraint if exists app_entity_invitations_status_check, drop column if exists message, drop column if exists responded_at, drop column if exists decline_reason, drop column if exists resend_count, drop column if exists last_sent_at`)
      await client.query(`alter table app_ownership_change_requests drop constraint if exists app_ownership_change_requests_status_check, drop column if exists approval_request_id, drop column if exists applied_at`)
      const [workspace] = (await client.query(`insert into app_workspaces (name, slug, created_by_user_id) values ('Upgrade Co', 'upgrade-co-' || floor(random()*1e9)::text, 'u') returning id`)).rows
      await client.query(`insert into app_sales_leads (workspace_id, company_name, client_name, owner_user_id) values ($1, 'Pre-existing lead', 'Someone', 'u')`, [workspace.id])

      await client.query(script)
      // A database that already had app_project_settings from an earlier upgrade lacks the newer columns: the script must add them.
      await client.query(`alter table app_project_deliverables drop column approved_at, drop column approved_by_user_id`)
      await client.query(`alter table app_project_settings drop column qa_required, drop column notify_clients_by_email, drop column acceptance_reminder_days, drop column remind_clients`)
      await client.query(script)
      await client.query(script) // idempotent

      const tables = (await client.query(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name)
      for (const table of NEW_TABLES) expect(tables, table).toContain(table)
      const columns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_sales_leads'`)).rows.map((r) => r.column_name)
      expect(columns).toEqual(expect.arrayContaining(['email', 'phone', 'website', 'created_by_user_id', 'merged_into_lead_id', 'merged_at']))
      const inviteColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_workspace_invitations'`)).rows.map((r) => r.column_name)
      expect(inviteColumns).toEqual(expect.arrayContaining(['client_id', 'project_ids']))
      const auditColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_audit_logs'`)).rows.map((r) => r.column_name)
      expect(auditColumns).toEqual(expect.arrayContaining(['sequence', 'prev_hash', 'event_hash', 'actor_role', 'correlation_id', 'source', 'reason']))
      // The upgrade makes the audit log refuse changes again.
      const [wsRow] = (await client.query(`select id from app_workspaces limit 1`)).rows
      await client.query(`insert into app_audit_logs (workspace_id, action, entity_type) values ($1, 'upgrade.test', 'x')`, [wsRow.id])
      await expect(client.query(`update app_audit_logs set action = 'tampered' where action = 'upgrade.test'`)).rejects.toThrow(/append-only/)
      await expect(client.query(`delete from app_audit_logs where action = 'upgrade.test'`)).rejects.toThrow(/append-only/)
      const partnerColumns = (await client.query(`select column_name from information_schema.columns where table_name in ('app_entity_invitations', 'app_ownership_change_requests')`)).rows.map((r) => r.column_name)
      expect(partnerColumns).toEqual(expect.arrayContaining(['message', 'responded_at', 'decline_reason', 'resend_count', 'last_sent_at', 'approval_request_id', 'applied_at']))
      const partnerIndexes = (await client.query(`select indexname from pg_indexes where tablename = 'app_entity_invitations'`)).rows.map((r) => r.indexname)
      expect(partnerIndexes).toContain('app_entity_invitations_pending_unique')
      const loanPaymentColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_company_loan_payments'`)).rows.map((r) => r.column_name)
      expect(loanPaymentColumns).toContain('idempotency_key')
      const currencyColumns = (await client.query(`select table_name from information_schema.columns where column_name = 'currency' and table_name in ('app_approval_policies', 'app_company_loans', 'app_company_loan_applications')`)).rows.map((r) => r.table_name)
      expect(currencyColumns.sort()).toEqual(['app_approval_policies', 'app_company_loan_applications', 'app_company_loans'])
      const ledgerTriggers = (await client.query(`select tgname from pg_trigger where tgname like 'app_journal%' and not tgisinternal`)).rows.map((r) => r.tgname)
      expect(ledgerTriggers).toEqual(expect.arrayContaining(['app_journal_lines_balanced', 'app_journal_entries_balanced', 'app_journal_entries_no_change', 'app_journal_lines_no_change']))
      const settingsColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_project_settings'`)).rows.map((r) => r.column_name)
      expect(settingsColumns).toEqual(expect.arrayContaining(['qa_required', 'notify_clients_by_email', 'acceptance_reminder_days', 'remind_clients']))
      const deliverableColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_project_deliverables'`)).rows.map((r) => r.column_name)
      expect(deliverableColumns).toEqual(expect.arrayContaining(['approved_at', 'approved_by_user_id']))
      const payrollItemColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_hr_payroll_items'`)).rows.map((r) => r.column_name)
      expect(payrollItemColumns).toContain('deduction_amount')
      const workspaceColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_workspaces'`)).rows.map((r) => r.column_name)
      expect(workspaceColumns).toContain('industry_label')
      const settingsExtra = (await client.query(`select column_name from information_schema.columns where table_name = 'app_project_settings'`)).rows.map((r) => r.column_name)
      expect(settingsExtra).toContain('allowed_file_extensions')
      const advanceColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_hr_advances'`)).rows.map((r) => r.column_name)
      expect(advanceColumns).toContain('written_off_amount')
      expect(indexesOf(await client.query(`select indexname from pg_indexes where tablename = 'app_hr_advances'`))).toContain('app_hr_advances_one_open_unique')
      // Existing rows survive and the new columns start empty.
      const lead = (await client.query(`select company_name, email, merged_into_lead_id from app_sales_leads where workspace_id = $1`, [workspace.id])).rows[0]
      expect(lead).toEqual({ company_name: 'Pre-existing lead', email: null, merged_into_lead_id: null })
      // The one-active-timer rule and the commission uniqueness came across with the script.
      const indexes = (await client.query(`select indexname from pg_indexes where schemaname = 'public'`)).rows.map((r) => r.indexname)
      expect(indexes).toEqual(expect.arrayContaining(['app_time_entries_one_active_idx', 'app_sales_leads_email_idx']))
      const constraints = (await client.query(`select conname from pg_constraint where connamespace = 'public'::regnamespace`)).rows.map((r) => r.conname)
      expect(constraints).toEqual(expect.arrayContaining(['app_commissions_payment_kind_unique', 'app_telephony_calls_provider_call_unique', 'app_time_entries_running_check']))
    } finally {
      await client.end()
    }
  })
})
