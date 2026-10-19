import { randomUUID } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertTestDatabase } from './fixtures'

/**
 * Defence in depth: the database itself refuses invalid HR and payroll rows, even if an application
 * bug or a manual SQL change tried to write them. These bypass the API on purpose.
 */

let client: Client
const workspaceId = randomUUID()
const employeeId = randomUUID()

const attempt = async (sql: string, params: unknown[] = []) => {
  await client.query('SAVEPOINT s')
  try {
    await client.query(sql, params)
    await client.query('RELEASE SAVEPOINT s')
    return 'ok'
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT s')
    return (error as { constraint?: string; message: string }).constraint ?? (error as Error).message
  }
}

beforeAll(async () => {
  assertTestDatabase()
  client = new Client({ connectionString: process.env.DATABASE_URL })
  await client.connect()
  await client.query('BEGIN')
  await client.query('INSERT INTO app_employees (id, workspace_id, name) VALUES ($1, $2, $3)', [employeeId, workspaceId, 'Constraint Test'])
})

afterAll(async () => {
  await client.query('ROLLBACK')
  await client.end()
})

describe('HR and payroll constraints', () => {
  it('compensation must be positive, start on the 1st, use a 3-letter currency and a known frequency', async () => {
    const insert = (month: string, amount: number, currency: string, frequency: string) =>
      attempt('INSERT INTO app_employee_compensation (workspace_id, employee_id, effective_month, gross_amount, currency, pay_frequency, created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [workspaceId, employeeId, month, amount, currency, frequency, 'tester'])
    expect(await insert('2026-05-01', 0, 'USD', 'monthly')).toBe('app_employee_compensation_positive_amount_check')
    expect(await insert('2026-05-15', 100, 'USD', 'monthly')).toBe('app_employee_compensation_month_start_check')
    expect(await insert('2026-05-01', 100, 'usd', 'monthly')).toBe('app_employee_compensation_currency_check')
    expect(await insert('2026-05-01', 100, 'USD', 'daily')).toBe('app_employee_compensation_frequency_check')
    expect(await insert('2026-05-01', 100, 'USD', 'monthly')).toBe('ok')
  })

  it('attendance must use a known status and clock-out cannot precede clock-in', async () => {
    const insert = (date: string, status: string, clockIn: string | null, clockOut: string | null) =>
      attempt('INSERT INTO app_hr_attendance (workspace_id, employee_id, attendance_date, status, clock_in, clock_out, recorded_by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [workspaceId, employeeId, date, status, clockIn, clockOut, 'tester'])
    expect(await insert('2026-05-02', 'vacation', null, null)).toBe('app_hr_attendance_status_check')
    expect(await insert('2026-05-03', 'present', '2026-05-03T10:00:00Z', '2026-05-03T09:00:00Z')).toBe('app_hr_attendance_clock_order_check')
    expect(await insert('2026-05-04', 'present', '2026-05-04T09:00:00Z', '2026-05-04T17:00:00Z')).toBe('ok')
  })

  it('leave must end after it starts and use known types and statuses', async () => {
    const insert = (start: string, end: string, type: string, status: string) =>
      attempt('INSERT INTO app_hr_leave_requests (workspace_id, employee_id, leave_type, start_date, end_date, status, created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [workspaceId, employeeId, type, start, end, status, 'tester'])
    expect(await insert('2026-06-10', '2026-06-09', 'annual', 'pending')).toBe('app_hr_leave_requests_dates_check')
    expect(await insert('2026-06-10', '2026-06-11', 'sabbatical', 'pending')).toBe('app_hr_leave_requests_type_check')
    expect(await insert('2026-06-10', '2026-06-11', 'annual', 'maybe')).toBe('app_hr_leave_requests_status_check')
    expect(await insert('2026-06-10', '2026-06-11', 'annual', 'pending')).toBe('ok')
  })

  it('payroll runs and items must be positive, dated on the 1st, with a known status and currency', async () => {
    const run = (month: string, currency: string, status: string, total: number) =>
      attempt('INSERT INTO app_hr_payroll_runs (workspace_id, period_month, currency, status, total_gross, created_by_user_id) VALUES ($1,$2,$3,$4,$5,$6)',
        [workspaceId, month, currency, status, total, 'tester'])
    expect(await run('2026-07-10', 'USD', 'draft', 100)).toBe('app_hr_payroll_runs_month_start_check')
    expect(await run('2026-07-01', 'US', 'draft', 100)).toBe('app_hr_payroll_runs_currency_check')
    expect(await run('2026-07-01', 'USD', 'exploded', 100)).toBe('app_hr_payroll_runs_status_check')
    expect(await run('2026-07-01', 'USD', 'draft', 0)).toBe('app_hr_payroll_runs_total_check')
    expect(await run('2026-07-01', 'USD', 'draft', 100)).toBe('ok')

    const [{ id: runId }] = (await client.query('SELECT id FROM app_hr_payroll_runs WHERE workspace_id = $1', [workspaceId])).rows
    const item = (amount: number, currency: string) =>
      attempt('INSERT INTO app_hr_payroll_items (workspace_id, payroll_run_id, employee_id, employee_name, gross_amount, currency, pay_frequency) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [workspaceId, runId, employeeId, 'Constraint Test', amount, currency, 'monthly'])
    expect(await item(-5, 'USD')).toBe('app_hr_payroll_items_amount_check')
    expect(await item(5, 'usd')).toBe('app_hr_payroll_items_currency_check')
    expect(await item(5, 'USD')).toBe('ok')
  })

  it('an HR row cannot point at an employee of another company', async () => {
    const other = randomUUID()
    const result = await attempt('INSERT INTO app_hr_attendance (workspace_id, employee_id, attendance_date, recorded_by_user_id) VALUES ($1,$2,$3,$4)', [other, employeeId, '2026-08-01', 'tester'])
    expect(result).toBe('app_hr_attendance_workspace_employee_fk')
  })
})
