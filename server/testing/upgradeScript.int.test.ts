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
describe('existing-database upgrade script', () => {
  it('upgrades an older database and can be run again without error or data loss', async () => {
    assertTestDatabase()
    const script = readFileSync(path.join(process.cwd(), 'database', 'leads_telephony_upgrade.sql'), 'utf8')
    const client = new Client({ connectionString: process.env.DATABASE_URL })
    await client.connect()
    const NEW_TABLES = [
      'app_sales_lead_ownership_events', 'app_commission_policies', 'app_client_acquisitions', 'app_commissions', 'app_commission_events',
      'app_telephony_calls', 'app_telephony_connections', 'app_telephony_do_not_call', 'app_telephony_webhook_events',
      'app_project_settings', 'app_project_events', 'app_time_entries', 'app_jobs', 'app_scheduler_runs',
      'app_qa_templates', 'app_deliverable_reviews', 'app_deliverable_defects', 'app_deliveries', 'app_delivery_events',
    ]
    try {
      // Put the database back into its "before" state.
      for (const table of NEW_TABLES) await client.query(`drop table if exists "${table}" cascade`)
      await client.query(`alter table app_sales_leads drop column if exists email, drop column if exists phone, drop column if exists website,
        drop column if exists created_by_user_id, drop column if exists merged_into_lead_id, drop column if exists merged_at`)
      await client.query(`drop index if exists app_workspace_invitations_client_idx`)
      await client.query(`alter table app_workspace_invitations drop column if exists client_id, drop column if exists project_ids`)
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
      const settingsColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_project_settings'`)).rows.map((r) => r.column_name)
      expect(settingsColumns).toEqual(expect.arrayContaining(['qa_required', 'notify_clients_by_email', 'acceptance_reminder_days', 'remind_clients']))
      const deliverableColumns = (await client.query(`select column_name from information_schema.columns where table_name = 'app_project_deliverables'`)).rows.map((r) => r.column_name)
      expect(deliverableColumns).toEqual(expect.arrayContaining(['approved_at', 'approved_by_user_id']))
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
