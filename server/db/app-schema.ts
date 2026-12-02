import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, text, timestamp, uuid, unique, uniqueIndex } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
}

export const users = pgTable('app_users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull(),
  status: text('status').default('active').notNull(),
  // Runs the Refay Management platform itself, across all companies. Null for everybody else. Not a company role: it is never granted from a
  // screen or an API, only from the server command `npm run platform:grant` (see server/platform/).
  platformRole: text('platform_role'),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  emailUnique: unique('app_users_email_unique').on(table.email),
  platformRoleCheck: check('app_users_platform_role_check', sql`${table.platformRole} is null or ${table.platformRole} in ('platform_admin', 'platform_support')`),
}))

// Settings that belong to the platform as a whole (not to any company), such as whether new companies need approval.
export const platformSettings = pgTable('app_platform_settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedByUserId: uuid('updated_by_user_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
})

// What platform staff are told is happening across companies: a company registered, someone joined or was hired, someone left.
// Counts and who/where only; never HR details (pay, reviews, documents). Newest first; each staff member has their own "seen up to" time.
export const platformFeed = pgTable('app_platform_feed', {
  id: uuid('id').defaultRandom().primaryKey(),
  kind: text('kind').notNull(),
  workspaceId: uuid('workspace_id'),
  companyName: text('company_name'),
  title: text('title').notNull(),
  body: text('body'),
  details: jsonb('details'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  createdIndex: index('app_platform_feed_created_idx').on(table.createdAt),
  workspaceIndex: index('app_platform_feed_workspace_idx').on(table.workspaceId),
}))

export const platformStaffState = pgTable('app_platform_staff_state', {
  userId: uuid('user_id').primaryKey(),
  feedSeenAt: timestamp('feed_seen_at', { withTimezone: true }).defaultNow().notNull(),
})

// What Refay Management charges companies. A plan is a price list entry; a company's subscription copies the price it agreed to, so changing
// a plan later never silently changes what an existing company pays. Recorded by the platform: no card is charged from here.
export const platformPlans = pgTable('app_platform_plans', {
  id: uuid('id').defaultRandom().primaryKey(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  priceAmount: numeric('price_amount', { precision: 12, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  // month | year. Revenue figures turn a yearly price into a monthly one by dividing by 12.
  billingInterval: text('billing_interval').default('month').notNull(),
  // The most active members a company on this plan should have; null = no limit. Shown against usage, not enforced yet.
  seatLimit: integer('seat_limit'),
  // Stored files a company on this plan may keep, in megabytes; null = the server's default. Applied only when the platform turns limits on.
  storageLimitMb: integer('storage_limit_mb'),
  status: text('status').default('active').notNull(),
  createdByUserId: uuid('created_by_user_id'),
  ...timestamps,
}, (table) => ({
  codeUnique: unique('app_platform_plans_code_unique').on(table.code),
  intervalCheck: check('app_platform_plans_interval_check', sql`${table.billingInterval} in ('month', 'year')`),
  statusCheck: check('app_platform_plans_status_check', sql`${table.status} in ('active', 'retired')`),
  priceCheck: check('app_platform_plans_price_check', sql`${table.priceAmount} >= 0`),
  storageCheck: check('app_platform_plans_storage_check', sql`${table.storageLimitMb} is null or ${table.storageLimitMb} > 0`),
}))

export const companySubscriptions = pgTable('app_company_subscriptions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  planId: uuid('plan_id').notNull(),
  // trialing = free for now; active = paying; past_due = should be paying but is not; cancelled = ended.
  status: text('status').default('active').notNull(),
  priceAmount: numeric('price_amount', { precision: 12, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  billingInterval: text('billing_interval').notNull(),
  startedOn: date('started_on').notNull(),
  trialEndsOn: date('trial_ends_on'),
  renewsOn: date('renews_on'),
  cancelledOn: date('cancelled_on'),
  note: text('note'),
  updatedByUserId: uuid('updated_by_user_id'),
  ...timestamps,
}, (table) => ({
  workspaceUnique: unique('app_company_subscriptions_workspace_unique').on(table.workspaceId),
  statusCheck: check('app_company_subscriptions_status_check', sql`${table.status} in ('trialing', 'active', 'past_due', 'cancelled')`),
  intervalCheck: check('app_company_subscriptions_interval_check', sql`${table.billingInterval} in ('month', 'year')`),
  priceCheck: check('app_company_subscriptions_price_check', sql`${table.priceAmount} >= 0`),
}))

// What the platform operators did, across companies. Append-only (the database refuses edits and deletes) and hash-chained like the
// company audit trail, but one chain for the whole platform because these actions belong to no single company.
export const platformAuditLogs = pgTable('app_platform_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  sequence: integer('sequence').notNull(),
  prevHash: text('prev_hash'),
  eventHash: text('event_hash').notNull(),
  // Null when the server command itself acted (granting the very first platform admin).
  actorUserId: uuid('actor_user_id'),
  actorRole: text('actor_role'),
  action: text('action').notNull(),
  targetType: text('target_type'),
  targetId: text('target_id'),
  details: jsonb('details'),
  reason: text('reason'),
  // human = a signed-in operator; cli = the server command.
  source: text('source').default('human').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  sequenceUnique: unique('app_platform_audit_logs_sequence_unique').on(table.sequence),
  sourceCheck: check('app_platform_audit_logs_source_check', sql`${table.source} in ('human', 'cli')`),
}))

export const userProfiles = pgTable('app_user_profiles', {
  userId: uuid('user_id').primaryKey(),
  phone: text('phone'),
  jobTitle: text('job_title'),
  bio: text('bio'),
  avatarUrl: text('avatar_url'),
  country: text('country'),
  timezone: text('timezone').default('UTC').notNull(),
  language: text('language').default('en').notNull(),
  preferredCurrency: text('preferred_currency').default('USD').notNull(),
  personalFinanceId: text('personal_finance_id'),
  dateFormat: text('date_format').default('YYYY-MM-DD').notNull(),
  emailNotifications: boolean('email_notifications').default(true).notNull(),
  inAppNotifications: boolean('in_app_notifications').default(true).notNull(),
  ...timestamps,
}, (table) => ({
  personalFinanceIdUnique: unique('app_user_profiles_personal_finance_id_unique').on(table.personalFinanceId),
}))

export const userCredentials = pgTable('app_user_credentials', {
  userId: uuid('user_id').primaryKey(),
  passwordHash: text('password_hash').notNull(),
  passwordUpdatedAt: timestamp('password_updated_at', { withTimezone: true }).defaultNow().notNull(),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
})

export const userSessions = pgTable('app_user_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  tokenHashUnique: unique('app_user_sessions_token_hash_unique').on(table.tokenHash),
}))
// Two-step sign-in. The authenticator secret is stored encrypted (AES-256-GCM); it is "pending" until the first code is confirmed (enabled_at is null).
export const userMfa = pgTable('app_user_mfa', {
  userId: uuid('user_id').primaryKey(),
  secretEnc: text('secret_enc').notNull(),
  enabledAt: timestamp('enabled_at', { withTimezone: true }),
  // The last 30-second step a code was accepted for, so the same code can never be used twice.
  lastUsedStep: integer('last_used_step').default(0).notNull(),
  // Wrong codes in a row; after 5 the second step is locked for 15 minutes, however many addresses the guesses come from.
  failedAttempts: integer('failed_attempts').default(0).notNull(),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
})

// One-time recovery codes for a lost phone. Only a hash is kept, and each code works once.
export const userRecoveryCodes = pgTable('app_user_recovery_codes', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  codeHash: text('code_hash').notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  userIndex: index('app_user_recovery_codes_user_idx').on(table.userId),
}))

// Between "the password was right" and "the code was right": short-lived, single-use, and limited in attempts.
export const mfaChallenges = pgTable('app_mfa_challenges', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  attempts: integer('attempts').default(0).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  tokenHashUnique: unique('app_mfa_challenges_token_hash_unique').on(table.tokenHash),
}))

export const passwordResetTokens = pgTable('app_password_reset_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  tokenHashUnique: unique('app_password_reset_tokens_token_hash_unique').on(table.tokenHash),
}))
export const workspaces = pgTable('app_workspaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  legalStructure: text('legal_structure').default('other').notNull(),
  industryType: text('industry_type').default('services').notNull(),
  // What the company calls its own line of business, in its own words. Required when the industry is "other".
  industryLabel: text('industry_label'),
  country: text('country'),
  taxId: text('tax_id'),
  currency: text('currency').default('USD').notNull(),
  metadata: jsonb('metadata').default({}).notNull(),
  createdByUserId: text('created_by_user_id'),
  // pending = registered, waiting for the platform to approve it; active = live; suspended / rejected = decided by the platform.
  // Companies that existed before approval was introduced stay active.
  status: text('status').default('active').notNull(),
  // Who at the platform last decided, when, and why (a rejection or suspension always gives a reason).
  statusReason: text('status_reason'),
  statusChangedAt: timestamp('status_changed_at', { withTimezone: true }),
  statusChangedByUserId: text('status_changed_by_user_id'),
  ...timestamps,
}, (table) => ({
  slugUnique: unique('app_workspaces_slug_unique').on(table.slug),
  statusCheck: check('app_workspaces_status_check', sql`${table.status} in ('pending', 'active', 'suspended', 'rejected', 'deleted')`),
}))

export const memberships = pgTable('app_memberships', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  role: text('role').notNull(),
  status: text('status').default('active').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  workspaceUserUnique: unique('app_memberships_workspace_user_unique').on(table.workspaceId, table.userId),
}))

export const entityOwnerships = pgTable('app_entity_ownerships', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  ownershipPercent: numeric('ownership_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  profitSharePercent: numeric('profit_share_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  entityRole: text('entity_role').default('member').notNull(),
  status: text('status').default('active').notNull(),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  workspaceUserUnique: unique('app_entity_ownership_workspace_user_unique').on(table.workspaceId, table.userId),
}))

export const entityInvitations = pgTable('app_entity_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  invitedByUserId: text('invited_by_user_id').notNull(),
  email: text('email').notNull(),
  role: text('role').default('member').notNull(),
  ownershipPercent: numeric('ownership_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  profitSharePercent: numeric('profit_share_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  tokenHash: text('token_hash').notNull(),
  status: text('status').default('pending').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedByUserId: text('accepted_by_user_id'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  // Lifecycle: pending -> accepted | declined | revoked | expired. The percentages are what the partner is offered; they do not take
  // effect on acceptance. Ownership only changes through an approved ownership change.
  message: text('message'),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  declineReason: text('decline_reason'),
  resendCount: integer('resend_count').default(0).notNull(),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  tokenUnique: unique('app_entity_invitations_token_unique').on(table.tokenHash),
  statusCheck: check('app_entity_invitations_status_check', sql`${table.status} in ('draft', 'pending', 'accepted', 'declined', 'expired', 'revoked')`),
  onePendingPerEmail: uniqueIndex('app_entity_invitations_pending_unique').on(table.workspaceId, sql`lower(${table.email})`).where(sql`${table.status} = 'pending'`),
}))

export const workspaceInvitations = pgTable('app_workspace_invitations', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  invitedByUserId: text('invited_by_user_id').notNull(),
  email: text('email').notNull(),
  role: text('role').notNull(),
  department: text('department'),
  portalRole: text('portal_role'),
  name: text('name'),
  tokenHash: text('token_hash').notNull(),
  status: text('status').default('pending').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  acceptedByUserId: text('accepted_by_user_id'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  // Client-portal invitations: which client record this contact belongs to and which of its projects they may see.
  clientId: uuid('client_id'),
  projectIds: jsonb('project_ids').default([]).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  tokenUnique: unique('app_workspace_invitations_token_unique').on(table.tokenHash),
  clientIndex: index('app_workspace_invitations_client_idx').on(table.workspaceId, table.clientId),
}));
 
export const clients = pgTable('app_clients', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  company: text('company'),
  email: text('email'),
  phone: text('phone'),
  status: text('status').default('active').notNull(),
  ownerUserId: text('owner_user_id'),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
})

export const employees = pgTable('app_employees', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id'),
  employeeNumber: text('employee_number'),
  name: text('name').notNull(),
  department: text('department'),
  portalRole: text('portal_role'),
  title: text('title'),
  email: text('email'),
  status: text('status').default('active').notNull(),
  managerUserId: text('manager_user_id'),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
}, (table) => ({
  idWorkspaceUnique: unique('app_employees_id_workspace_unique').on(table.id, table.workspaceId),
}))

export const employeeCompensation = pgTable('app_employee_compensation', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  effectiveMonth: date('effective_month').notNull(),
  grossAmount: numeric('gross_amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  payFrequency: text('pay_frequency').default('monthly').notNull(),
  notes: text('notes'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  employeeMonthUnique: unique('app_employee_compensation_employee_month_unique').on(
    table.employeeId,
    table.effectiveMonth,
  ),
  employeeForeignKey: foreignKey({
    name: 'app_employee_compensation_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  ationpositiveamountcheckCheck: check('app_employee_compensation_positive_amount_check', sql`${table.grossAmount} > 0`),
  pensationmonthstartcheckCheck: check('app_employee_compensation_month_start_check', sql`EXTRACT(DAY FROM ${table.effectiveMonth}) = 1`),
  ompensationcurrencycheckCheck: check('app_employee_compensation_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  mpensationfrequencycheckCheck: check('app_employee_compensation_frequency_check', sql`${table.payFrequency} IN ('hourly', 'weekly', 'biweekly', 'semimonthly', 'monthly', 'annual')`),
}))

export const hrPayrollRuns = pgTable('app_hr_payroll_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  periodMonth: date('period_month').notNull(),
  currency: text('currency').notNull(),
  status: text('status').default('draft').notNull(),
  totalGross: numeric('total_gross', { precision: 14, scale: 2 }).notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  paidByUserId: text('paid_by_user_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  monthCurrencyUnique: unique('app_hr_payroll_runs_workspace_month_currency_unique').on(
    table.workspaceId,
    table.periodMonth,
    table.currency,
  ),
  idWorkspaceUnique: unique('app_hr_payroll_runs_id_workspace_unique').on(table.id, table.workspaceId),
  yrollrunsmonthstartcheckCheck: check('app_hr_payroll_runs_month_start_check', sql`EXTRACT(DAY FROM ${table.periodMonth}) = 1`),
  payrollrunscurrencycheckCheck: check('app_hr_payroll_runs_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  hrpayrollrunsstatuscheckCheck: check('app_hr_payroll_runs_status_check', sql`${table.status} IN ('draft', 'approved', 'paid', 'cancelled')`),
  phrpayrollrunstotalcheckCheck: check('app_hr_payroll_runs_total_check', sql`${table.totalGross} > 0`),
}))

export const hrPayrollItems = pgTable('app_hr_payroll_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  payrollRunId: uuid('payroll_run_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  employeeName: text('employee_name').notNull(),
  employeeNumber: text('employee_number'),
  grossAmount: numeric('gross_amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  payFrequency: text('pay_frequency').notNull(),
  // Advance repayments taken from this person's pay. Never more than the gross amount, so net pay is never negative.
  deductionAmount: numeric('deduction_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  runEmployeeUnique: unique('app_hr_payroll_items_run_employee_unique').on(table.payrollRunId, table.employeeId),
  runForeignKey: foreignKey({
    name: 'app_hr_payroll_items_workspace_run_fk',
    columns: [table.payrollRunId, table.workspaceId],
    foreignColumns: [hrPayrollRuns.id, hrPayrollRuns.workspaceId],
  }).onDelete('cascade'),
  employeeForeignKey: foreignKey({
    name: 'app_hr_payroll_items_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  rpayrollitemsamountcheckCheck: check('app_hr_payroll_items_amount_check', sql`${table.grossAmount} > 0`),
  ayrollitemscurrencycheckCheck: check('app_hr_payroll_items_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  payrollitemsdeductioncheckCheck: check('app_hr_payroll_items_deduction_check', sql`${table.deductionAmount} >= 0 AND ${table.deductionAmount} <= ${table.grossAmount}`),
}))

export const hrAdvances = pgTable('app_hr_advances', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  installments: integer('installments').notNull(),
  // Equal share, rounded up to the cent; the last deduction is whatever remains.
  installmentAmount: numeric('installment_amount', { precision: 14, scale: 2 }).notNull(),
  reason: text('reason').notNull(),
  status: text('status').default('pending_approval').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  disbursedAccountId: uuid('disbursed_account_id'),
  disbursedAt: timestamp('disbursed_at', { withTimezone: true }),
  // Counted only when the payroll run that deducted it is PAID.
  repaidAmount: numeric('repaid_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  // What the company gave up when the person left owing money. Recorded by finance, with a reason, in the ledger.
  writtenOffAmount: numeric('written_off_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  ...timestamps,
}, (table) => ({
  employeeForeignKey: foreignKey({
    name: 'app_hr_advances_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  workspaceIndex: index('app_hr_advances_workspace_idx').on(table.workspaceId, table.status),
  // One open advance per employee: a second request is refused until the first is repaid, rejected or cancelled.
  openUnique: uniqueIndex('app_hr_advances_one_open_unique').on(table.employeeId).where(sql`${table.status} in ('pending_approval', 'approved', 'disbursed')`),
  statusCheck: check('app_hr_advances_status_check', sql`${table.status} in ('pending_approval', 'approved', 'disbursed', 'repaid', 'written_off', 'rejected', 'cancelled', 'needs_revision')`),
  amountCheck: check('app_hr_advances_amount_check', sql`${table.amount} > 0 AND ${table.installmentAmount} > 0`),
  installmentsCheck: check('app_hr_advances_installments_check', sql`${table.installments} between 1 and 36`),
  repaidCheck: check('app_hr_advances_repaid_check', sql`${table.repaidAmount} >= 0 AND ${table.writtenOffAmount} >= 0 AND ${table.repaidAmount} + ${table.writtenOffAmount} <= ${table.amount}`),
}))

export const hrPayrollDeductions = pgTable('app_hr_payroll_deductions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  payrollRunId: uuid('payroll_run_id').notNull(),
  payrollItemId: uuid('payroll_item_id').notNull(),
  advanceId: uuid('advance_id').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  // An advance is deducted at most once per payroll run.
  runAdvanceUnique: unique('app_hr_payroll_deductions_run_advance_unique').on(table.payrollRunId, table.advanceId),
  advanceIndex: index('app_hr_payroll_deductions_advance_idx').on(table.advanceId),
  amountCheck: check('app_hr_payroll_deductions_amount_check', sql`${table.amount} > 0`),
}))

export const hrOffboardings = pgTable('app_hr_offboardings', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  lastWorkingDay: date('last_working_day').notNull(),
  reason: text('reason').notNull(),
  // What happens to an unpaid salary advance: 'none' (decide later), 'settle_in_final_pay' (the next payroll draft deducts the whole
  // balance, up to that month's gross pay), or 'write_off' (finance gives it up, recorded in the ledger).
  advanceTreatment: text('advance_treatment').default('none').notNull(),
  writeOffReason: text('write_off_reason'),
  status: text('status').default('initiated').notNull(),
  initiatedByUserId: text('initiated_by_user_id').notNull(),
  completedByUserId: text('completed_by_user_id'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  employeeForeignKey: foreignKey({
    name: 'app_hr_offboardings_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  workspaceIndex: index('app_hr_offboardings_workspace_idx').on(table.workspaceId, table.status),
  // One offboarding in progress per employee.
  openUnique: uniqueIndex('app_hr_offboardings_one_open_unique').on(table.employeeId).where(sql`${table.status} = 'initiated'`),
  statusCheck: check('app_hr_offboardings_status_check', sql`${table.status} in ('initiated', 'completed', 'cancelled')`),
  treatmentCheck: check('app_hr_offboardings_treatment_check', sql`${table.advanceTreatment} in ('none', 'settle_in_final_pay', 'write_off')`),
}))

export const hrPeopleRecords = pgTable('app_hr_people_records', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id'),
  parentId: uuid('parent_id'),
  recordType: text('record_type').notNull(),
  title: text('title').notNull(),
  status: text('status').notNull(),
  dueDate: date('due_date'),
  details: jsonb('details').default({}).notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  updatedByUserId: text('updated_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  idWorkspaceUnique: unique('app_hr_people_records_id_workspace_unique').on(table.id, table.workspaceId),
  employeeForeignKey: foreignKey({
    name: 'app_hr_people_records_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  workspaceTypeIndex: index('app_hr_people_records_workspace_type_idx').on(table.workspaceId, table.recordType, table.createdAt),
  employeeIndex: index('app_hr_people_records_employee_idx').on(table.employeeId, table.createdAt),
  typeCheck: check('app_hr_people_records_type_check', sql`${table.recordType} in ('requisition', 'candidate', 'onboarding_task', 'probation', 'performance_review', 'training', 'certification', 'employment_document', 'equipment', 'hr_case')`),
  titleCheck: check('app_hr_people_records_title_check', sql`length(trim(${table.title})) between 1 and 160`),
  statusCheck: check('app_hr_people_records_status_check', sql`${table.status} in ('open', 'on_hold', 'filled', 'cancelled', 'applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'pending', 'in_progress', 'completed', 'waived', 'scheduled', 'passed', 'extended', 'failed', 'draft', 'planned', 'active', 'expired', 'revoked', 'current', 'archived', 'assigned', 'returned', 'lost', 'investigating', 'resolved', 'closed')`),
}))

export const hrPeopleRecordFiles = pgTable('app_hr_people_record_files', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  recordId: uuid('record_id').notNull(),
  versionNumber: integer('version_number').notNull(),
  filePath: text('file_path').notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').notNull(),
  sha256: text('sha256').notNull(),
  uploadedByUserId: text('uploaded_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  recordForeignKey: foreignKey({
    name: 'app_hr_people_record_files_workspace_record_fk',
    columns: [table.recordId, table.workspaceId],
    foreignColumns: [hrPeopleRecords.id, hrPeopleRecords.workspaceId],
  }).onDelete('cascade'),
  recordVersionUnique: unique('app_hr_people_record_files_record_version_unique').on(table.recordId, table.versionNumber),
  recordIndex: index('app_hr_people_record_files_record_idx').on(table.recordId, table.createdAt),
  sizeCheck: check('app_hr_people_record_files_size_check', sql`${table.fileSize} > 0`),
}))

// Service catalog: what the company sells, grouped by category the company defines, and reusable project templates (a list of tasks and
// deliverables with day offsets). Applying a template COPIES its items into a project, so editing a template later never changes work
// that was already created. Prices here are internal defaults and are never shown to clients.
export const serviceCategories = pgTable('app_service_categories', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
  status: text('status').default('active').notNull(),
  ...timestamps,
}, (table) => ({
  nameUnique: uniqueIndex('app_service_categories_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
  statusCheck: check('app_service_categories_status_check', sql`${table.status} in ('active', 'archived')`),
}))

export const services = pgTable('app_services', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  categoryId: uuid('category_id'),
  name: text('name').notNull(),
  description: text('description'),
  pricingUnit: text('pricing_unit').default('fixed').notNull(),
  defaultPrice: numeric('default_price', { precision: 14, scale: 2 }),
  currency: text('currency'),
  defaultDurationDays: integer('default_duration_days'),
  status: text('status').default('active').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  nameUnique: uniqueIndex('app_services_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
  categoryIndex: index('app_services_category_idx').on(table.workspaceId, table.categoryId),
  categoryForeignKey: foreignKey({ name: 'app_services_category_fk', columns: [table.categoryId], foreignColumns: [serviceCategories.id] }).onDelete('set null'),
  statusCheck: check('app_services_status_check', sql`${table.status} in ('active', 'archived')`),
  unitCheck: check('app_services_unit_check', sql`${table.pricingUnit} in ('fixed', 'hour', 'day', 'item', 'unit')`),
  priceCheck: check('app_services_price_check', sql`(${table.defaultPrice} is null and ${table.currency} is null) or (${table.defaultPrice} >= 0 and ${table.currency} ~ '^[A-Z]{3}$')`),
  durationCheck: check('app_services_duration_check', sql`${table.defaultDurationDays} is null or ${table.defaultDurationDays} between 1 and 3650`),
}))

export const projectTemplates = pgTable('app_project_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  serviceId: uuid('service_id'),
  name: text('name').notNull(),
  description: text('description'),
  // [{ title, description?, offsetDays, estimatedHours?, priority? }] and [{ title, description?, offsetDays }]; checked when saved.
  tasks: jsonb('tasks').default([]).notNull(),
  deliverables: jsonb('deliverables').default([]).notNull(),
  status: text('status').default('active').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  nameUnique: uniqueIndex('app_project_templates_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
  serviceForeignKey: foreignKey({ name: 'app_project_templates_service_fk', columns: [table.serviceId], foreignColumns: [services.id] }).onDelete('set null'),
  statusCheck: check('app_project_templates_status_check', sql`${table.status} in ('active', 'archived')`),
}))

// Payment and bank feeds. A connection is one account at a payment provider or bank whose activity flows into the company's books. Every
// event or statement line becomes ONE movement (unique per connection and external id, so a repeated delivery changes nothing). A movement
// is evidence of what happened at the provider; it reaches the ledger only when someone with finance rights matches or posts it, and that
// step is audited. Secrets are encrypted (AES-256-GCM) and never returned by any API.
export const paymentConnections = pgTable('app_payment_connections', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  status: text('status').default('active').notNull(),
  // Only the SHA-256 of the unguessable webhook token is stored; the token is shown once. Null for connections that only import statements.
  webhookTokenHash: text('webhook_token_hash'),
  webhookSecretEncrypted: text('webhook_secret_encrypted'),
  // The company bank account this connection's money lands in; used when a movement is posted without choosing another.
  defaultAccountId: uuid('default_account_id'),
  lastEventAt: timestamp('last_event_at', { withTimezone: true }),
  lastError: text('last_error'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  tokenUnique: uniqueIndex('app_payment_connections_token_unique').on(table.webhookTokenHash).where(sql`${table.webhookTokenHash} is not null`),
  workspaceIndex: index('app_payment_connections_workspace_idx').on(table.workspaceId),
  providerCheck: check('app_payment_connections_provider_check', sql`${table.provider} in ('stripe', 'airwallex', 'generic_webhook', 'paypal', 'wise', 'mercury', 'payoneer', 'bank', 'manual')`),
  statusCheck: check('app_payment_connections_status_check', sql`${table.status} in ('active', 'disabled')`),
}))

export const paymentMovements = pgTable('app_payment_movements', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  provider: text('provider').notNull(),
  externalId: text('external_id').notNull(),
  direction: text('direction').notNull(),
  kind: text('kind').default('payment').notNull(),
  amount: numeric('amount', { precision: 16, scale: 2 }).notNull(),
  // What the provider kept. Zero when the provider did not report a fee (see details.feeReported).
  feeAmount: numeric('fee_amount', { precision: 16, scale: 2 }).default('0').notNull(),
  currency: text('currency').notNull(),
  status: text('status').default('succeeded').notNull(),
  method: text('method'),
  counterpartyName: text('counterparty_name'),
  reference: text('reference'),
  description: text('description'),
  occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
  source: text('source').notNull(),
  importBatchId: text('import_batch_id'),
  // SHA-256 of the original payload or line, so the evidence can be matched to what the provider sent without storing sensitive extras.
  rawHash: text('raw_hash'),
  details: jsonb('details').default({}).notNull(),
  matchState: text('match_state').default('unmatched').notNull(),
  invoiceId: uuid('invoice_id'),
  paymentRequestId: uuid('payment_request_id'),
  accountId: uuid('account_id'),
  journalEntryId: uuid('journal_entry_id'),
  handledByUserId: text('handled_by_user_id'),
  handledAt: timestamp('handled_at', { withTimezone: true }),
  handlingNote: text('handling_note'),
  ...timestamps,
}, (table) => ({
  externalUnique: unique('app_payment_movements_external_unique').on(table.connectionId, table.externalId),
  workspaceIndex: index('app_payment_movements_workspace_idx').on(table.workspaceId, table.matchState, table.occurredAt),
  directionCheck: check('app_payment_movements_direction_check', sql`${table.direction} in ('in', 'out')`),
  kindCheck: check('app_payment_movements_kind_check', sql`${table.kind} in ('payment', 'refund', 'payout', 'transfer', 'fee', 'adjustment')`),
  statusCheck: check('app_payment_movements_status_check', sql`${table.status} in ('pending', 'succeeded', 'failed', 'refunded')`),
  matchCheck: check('app_payment_movements_match_check', sql`${table.matchState} in ('unmatched', 'matched', 'ignored')`),
  sourceCheck: check('app_payment_movements_source_check', sql`${table.source} in ('webhook', 'import', 'manual')`),
  amountCheck: check('app_payment_movements_amount_check', sql`${table.amount} > 0 and ${table.feeAmount} >= 0`),
  currencyCheck: check('app_payment_movements_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const projects = pgTable('app_projects', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  clientId: uuid('client_id'),
  name: text('name').notNull(),
  projectNumber: text('project_number'),
  status: text('status').default('planning').notNull(),
  startDate: date('start_date'),
  dueDate: date('due_date'),
  budget: numeric('budget', { precision: 14, scale: 2 }).default('0').notNull(),
  ownerUserId: text('owner_user_id'),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
})

export const projectAccess = pgTable('app_project_access', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  userId: text('user_id').notNull(),
  accessRole: text('access_role').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  projectUserUnique: unique('app_project_access_project_user_unique').on(table.projectId, table.userId),
}))

export const reminders = pgTable('app_reminders', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id'),
  title: text('title').notNull(),
  description: text('description'),
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  status: text('status').default('pending').notNull(),
  recurrence: text('recurrence'),
  assignedTo: text('assigned_to'),
  createdBy: text('created_by'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  /** Who the reminder was addressed to: { mode: none|all|department|specific, departmentIds, userIds }. */
  audience: jsonb('audience').default({}).notNull(),
  ...timestamps,
})

export const notifications = pgTable('app_notifications', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id'),
  recipientUserId: text('recipient_user_id').notNull(),
  type: text('type').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  entityType: text('entity_type'),
  entityId: uuid('entity_id'),
  readAt: timestamp('read_at', { withTimezone: true }),
  desktopRequested: boolean('desktop_requested').default(false).notNull(),
  createdAt: timestamps.createdAt,
})

export const salesLeads = pgTable('app_sales_leads', {
  id: uuid('id').defaultRandom().primaryKey(), workspaceId: uuid('workspace_id').notNull(), companyName: text('company_name').notNull(), clientName: text('client_name').notNull(), companyDescription: text('company_description'), scopeOfWork: text('scope_of_work'), source: text('source'), stage: text('stage').default('new').notNull(), temperature: text('temperature').default('warm').notNull(), estimatedValue: numeric('estimated_value', { precision: 14, scale: 2 }).default('0').notNull(), ownerUserId: text('owner_user_id').notNull(), teamLeadUserId: text('team_lead_user_id'), nextFollowUpAt: timestamp('next_follow_up_at', { withTimezone: true }), notes: text('notes'),
  email: text('email'), phone: text('phone'), website: text('website'),
  createdByUserId: text('created_by_user_id'),
  // A merged lead is kept (never deleted) and points at the surviving lead; it is hidden from lists.
  mergedIntoLeadId: uuid('merged_into_lead_id'), mergedAt: timestamp('merged_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  emailIndex: index('app_sales_leads_email_idx').on(table.workspaceId, table.email),
  phoneIndex: index('app_sales_leads_phone_idx').on(table.workspaceId, table.phone),
}))

// Append-only history of who owned a lead and why it changed. Commission attribution is never changed
// silently: every event records whether it is unchanged or needs a commission-policy review.
export const salesLeadOwnershipEvents = pgTable('app_sales_lead_ownership_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  leadId: uuid('lead_id').notNull(),
  eventType: text('event_type').notNull(),
  fromOwnerUserId: text('from_owner_user_id'),
  toOwnerUserId: text('to_owner_user_id'),
  changedByUserId: text('changed_by_user_id').notNull(),
  reason: text('reason'),
  commissionAttribution: text('commission_attribution').default('unchanged').notNull(),
  relatedLeadId: uuid('related_lead_id'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  leadIndex: index('app_sales_lead_ownership_events_lead_idx').on(table.workspaceId, table.leadId, table.createdAt),
  typeCheck: check('app_sales_lead_ownership_events_type_check', sql`${table.eventType} in ('created', 'reassigned', 'merged')`),
  attributionCheck: check('app_sales_lead_ownership_events_attr_check', sql`${table.commissionAttribution} in ('unchanged', 'review_required')`),
}))

export const salesActivities = pgTable('app_sales_activities', {
  id: uuid('id').defaultRandom().primaryKey(), workspaceId: uuid('workspace_id').notNull(), leadId: uuid('lead_id').notNull(), ownerUserId: text('owner_user_id').notNull(), activityType: text('activity_type').notNull(), subject: text('subject').notNull(), notes: text('notes'), scheduledAt: timestamp('scheduled_at', { withTimezone: true }), completedAt: timestamp('completed_at', { withTimezone: true }), outcome: text('outcome'), createdAt: timestamps.createdAt,
})

export const salesQuotes = pgTable('app_sales_quotes', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  leadId: uuid('lead_id').notNull(),
  clientId: uuid('client_id'),
  projectId: uuid('project_id'),
  quoteNumber: text('quote_number').notNull(),
  title: text('title').notNull(),
  clientEmail: text('client_email').notNull(),
  currency: text('currency').notNull(),
  status: text('status').default('draft').notNull(),
  validUntil: date('valid_until'),
  subtotal: numeric('subtotal', { precision: 14, scale: 2 }).default('0').notNull(),
  notes: text('notes'),
  createdByUserId: text('created_by_user_id').notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  reviewNote: text('review_note'),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  acceptedByUserId: text('accepted_by_user_id'),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  clientResponseNote: text('client_response_note'),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  quoteNumberUnique: unique('app_sales_quotes_workspace_number_unique').on(table.workspaceId, table.quoteNumber),
  statusCheck: check('app_sales_quotes_status_check', sql`${table.status} IN ('draft', 'pending_approval', 'changes_requested', 'approved', 'sent', 'accepted', 'declined', 'converted', 'void')`),
  subtotalCheck: check('app_sales_quotes_subtotal_check', sql`${table.subtotal} >= 0`),
  currencyCheck: check('app_sales_quotes_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const salesQuoteItems = pgTable('app_sales_quote_items', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  quoteId: uuid('quote_id').notNull(),
  description: text('description').notNull(),
  // The catalog service this line was priced from, if any. When the quotation becomes a project, the service's project template supplies its tasks and deliverables.
  serviceId: uuid('service_id'),
  quantity: numeric('quantity', { precision: 10, scale: 2 }).notNull(),
  unitPrice: numeric('unit_price', { precision: 14, scale: 2 }).notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  sortOrder: integer('sort_order').default(0).notNull(),
}, (table) => ({
  quoteIndex: index('app_sales_quote_items_quote_idx').on(table.workspaceId, table.quoteId, table.sortOrder),
  quantityCheck: check('app_sales_quote_items_quantity_check', sql`${table.quantity} > 0`),
  unitPriceCheck: check('app_sales_quote_items_unit_price_check', sql`${table.unitPrice} >= 0`),
  amountCheck: check('app_sales_quote_items_amount_check', sql`${table.amount} >= 0`),
}))

export const attendanceRecords = pgTable('app_attendance_records', {
  id: uuid('id').defaultRandom().primaryKey(), workspaceId: uuid('workspace_id').notNull(), employeeUserId: text('employee_user_id').notNull(), attendanceDate: date('attendance_date').notNull(), clockIn: timestamp('clock_in', { withTimezone: true }), clockOut: timestamp('clock_out', { withTimezone: true }), status: text('status').default('present').notNull(), notes: text('notes'), createdAt: timestamps.createdAt,
})

export const hrAttendance = pgTable('app_hr_attendance', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  attendanceDate: date('attendance_date').notNull(),
  status: text('status').default('present').notNull(),
  clockIn: timestamp('clock_in', { withTimezone: true }),
  clockOut: timestamp('clock_out', { withTimezone: true }),
  notes: text('notes'),
  recordedByUserId: text('recorded_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  employeeDateUnique: unique('app_hr_attendance_employee_date_unique').on(table.employeeId, table.attendanceDate),
  employeeForeignKey: foreignKey({
    name: 'app_hr_attendance_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  phrattendancestatuscheckCheck: check('app_hr_attendance_status_check', sql`${table.status} IN ('present', 'absent', 'late', 'half_day', 'remote')`),
  ttendanceclockordercheckCheck: check('app_hr_attendance_clock_order_check', sql`${table.clockOut} IS NULL OR ${table.clockIn} IS NULL OR ${table.clockOut} >= ${table.clockIn}`),
}))

export const hrLeaveRequests = pgTable('app_hr_leave_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeId: uuid('employee_id').notNull(),
  leaveType: text('leave_type').notNull(),
  startDate: date('start_date').notNull(),
  endDate: date('end_date').notNull(),
  reason: text('reason'),
  status: text('status').default('pending').notNull(),
  reviewedByUserId: text('reviewed_by_user_id'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewNote: text('review_note'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  employeeForeignKey: foreignKey({
    name: 'app_hr_leave_requests_workspace_employee_fk',
    columns: [table.employeeId, table.workspaceId],
    foreignColumns: [employees.id, employees.workspaceId],
  }).onDelete('cascade'),
  rleaverequestsdatescheckCheck: check('app_hr_leave_requests_dates_check', sql`${table.endDate} >= ${table.startDate}`),
  leaverequestsstatuscheckCheck: check('app_hr_leave_requests_status_check', sql`${table.status} IN ('pending', 'approved', 'declined', 'cancelled')`),
}))

export const hrLeavePolicies = pgTable('app_hr_leave_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  leaveType: text('leave_type').notNull(),
  // Working days per calendar year. NULL means this type has no balance (for example unpaid leave): requests are never blocked by it.
  annualAllowanceDays: numeric('annual_allowance_days', { precision: 6, scale: 2 }),
  // Most unused days that roll into the next year. 0 means unused days expire.
  carryOverMaxDays: numeric('carry_over_max_days', { precision: 6, scale: 2 }).default('0').notNull(),
  updatedByUserId: text('updated_by_user_id'),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  typeUnique: unique('app_hr_leave_policies_type_unique').on(table.workspaceId, table.leaveType),
  allowanceCheck: check('app_hr_leave_policies_allowance_check', sql`${table.annualAllowanceDays} IS NULL OR (${table.annualAllowanceDays} >= 0 AND ${table.annualAllowanceDays} <= 366)`),
  carryCheck: check('app_hr_leave_policies_carry_check', sql`${table.carryOverMaxDays} >= 0 AND ${table.carryOverMaxDays} <= 366`),
}))

export const auditLogs = pgTable('app_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  entityType: text('entity_type').notNull(),
  entityId: uuid('entity_id'),
  beforeData: jsonb('before_data'),
  afterData: jsonb('after_data'),
  createdAt: timestamps.createdAt,
  // Tamper evidence: events of a company form a hash chain (sequence 1, 2, 3... each event's hash covers the previous hash).
  // Rows written before the chain existed have no sequence and are reported as "unchained", never silently trusted.
  sequence: integer('sequence'),
  prevHash: text('prev_hash'),
  eventHash: text('event_hash'),
  actorRole: text('actor_role'),
  correlationId: text('correlation_id'),
  // human = a person acting; automation = a scheduled job or workflow under a policy; admin = platform/exceptional access.
  source: text('source').default('human').notNull(),
  reason: text('reason'),
}, (table) => ({
  chainUnique: unique('app_audit_logs_workspace_sequence_unique').on(table.workspaceId, table.sequence),
  sourceCheck: check('app_audit_logs_source_check', sql`${table.source} in ('human', 'automation', 'admin')`),
}))


// Personal finance is owned by the authenticated person, not by a company workspace.
// This keeps personal cash, transactions, assets, and liabilities isolated from entity data.
export const personalAccounts = pgTable('app_personal_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: text('name').notNull(),
  accountType: text('account_type').default('cash').notNull(),
  currency: text('currency').default('USD').notNull(),
  openingBalance: numeric('opening_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  status: text('status').default('active').notNull(),
  // Where the account came from: null = entered by the person; demo_bank = the labelled sample bank. A real bank connection would add its own value.
  provider: text('provider'),
  institutionName: text('institution_name'),
  ...timestamps,
})

export const personalTransactions = pgTable('app_personal_transactions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  accountId: uuid('account_id').notNull(),
  transactionType: text('transaction_type').notNull(),
  category: text('category'),
  description: text('description'),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  transactionDate: date('transaction_date').notNull(),
  notes: text('notes'),
  sourceType: text('source_type'),
  sourceId: uuid('source_id'),
  ...timestamps,
}, (table) => ({
  recurringSourceUnique: unique('app_personal_transactions_source_date_unique').on(table.userId, table.sourceType, table.sourceId, table.transactionDate),
}))

// Money a person put into a company they own part of, or a repayment the company made to them. Each is posted to a personal account as a transaction,
// so balances and the figures built on them stay exact. Distributions are never recorded here: they come from the company's own books.
export const personalWealthEvents = pgTable('app_personal_wealth_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  workspaceId: uuid('workspace_id'),
  kind: text('kind').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  eventDate: date('event_date').notNull(),
  accountId: uuid('account_id'),
  reference: text('reference'),
  notes: text('notes'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  userIndex: index('app_personal_wealth_events_user_idx').on(table.userId, table.eventDate),
  kindCheck: check('app_personal_wealth_events_kind_check', sql`${table.kind} in ('capital_contribution', 'loan_repayment')`),
  amountCheck: check('app_personal_wealth_events_amount_check', sql`${table.amount} > 0`),
}))

export const personalAssets = pgTable('app_personal_assets', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: text('name').notNull(),
  assetType: text('asset_type').notNull(),
  currentValue: numeric('current_value', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  status: text('status').default('active').notNull(),
  notes: text('notes'),
  ...timestamps,
})

export const personalLiabilities = pgTable('app_personal_liabilities', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: text('name').notNull(),
  liabilityType: text('liability_type').notNull(),
  currentBalance: numeric('current_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  originalBalance: numeric('original_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  interestRate: numeric('interest_rate', { precision: 7, scale: 4 }).default('0').notNull(),
  paymentAmount: numeric('payment_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  paymentFrequency: text('payment_frequency').default('monthly').notNull(),
  nextPaymentDate: date('next_payment_date'),
  startDate: date('start_date'),
  currency: text('currency').default('USD').notNull(),
  status: text('status').default('active').notNull(),
  notes: text('notes'),
  linkedCompanyLoanId: uuid('linked_company_loan_id'),
  ...timestamps,
})
/*
 * Company loans
 *
 * A company-issued loan is the source-of-truth financial relationship.
 * The borrower's Personal Finance liability is linked to this loan.
 */
export const companyLoans = pgTable('app_company_loans', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  loanNumber: text('loan_number').notNull(),
  borrowerUserId: uuid('borrower_user_id').notNull(),
  borrowerName: text('borrower_name').notNull(),
  borrowerEmail: text('borrower_email'),
  borrowerRole: text('borrower_role'),
  name: text('name').notNull(),
  loanType: text('loan_type').notNull(),
  currency: text('currency').default('USD').notNull(),
  principalAmount: numeric('principal_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  currentBalance: numeric('current_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  interestRate: numeric('interest_rate', { precision: 7, scale: 4 }).default('0').notNull(),
  monthlyPayment: numeric('monthly_payment', { precision: 14, scale: 2 }).default('0').notNull(),
  originationDate: date('origination_date').notNull(),
  maturityDate: date('maturity_date'),
  nextPaymentDue: date('next_payment_due'),
  repaymentMethod: text('repayment_method'),
  status: text('status').default('pending_approval').notNull(),
  approvalStatus: text('approval_status').default('pending').notNull(),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  purpose: text('purpose'),
  notes: text('notes'),
  personalLiabilityId: uuid('personal_liability_id'),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
}, (table) => ({
  loanNumberUnique: unique('app_company_loans_workspace_number_unique').on(
    table.workspaceId,
    table.loanNumber,
  ),
}))

export const companyLoanEligibilityPolicies = pgTable('app_company_loan_eligibility_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  personType: text('person_type').notNull(),
  minimumTenureDays: integer('minimum_tenure_days').default(0).notNull(),
  maximumLoanAmount: numeric('maximum_loan_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  salaryMultiple: numeric('salary_multiple', { precision: 7, scale: 4 }),
  maximumActiveLoans: integer('maximum_active_loans').default(1).notNull(),
  minimumGapDays: integer('minimum_gap_days').default(0).notNull(),
  allowProbation: boolean('allow_probation').default(false).notNull(),
  requireActiveStatus: boolean('require_active_status').default(true).notNull(),
  allowAdminOverride: boolean('allow_admin_override').default(true).notNull(),
  status: text('status').default('active').notNull(),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
}, (table) => ({
  workspacePersonTypeUnique: unique('app_company_loan_eligibility_workspace_person_type_unique').on(table.workspaceId, table.personType),
}))

export const companyLoanApplications = pgTable('app_company_loan_applications', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  applicantUserId: uuid('applicant_user_id').notNull(),
  personalFinanceId: text('personal_finance_id').notNull(),
  applicantName: text('applicant_name').notNull(),
  applicantRole: text('applicant_role').notNull(),
  requestedAmount: numeric('requested_amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').default('USD').notNull(),
  requestedTermMonths: integer('requested_term_months'),
  purpose: text('purpose').notNull(),
  repaymentMethod: text('repayment_method'),
  status: text('status').default('pending').notNull(),
  eligibilityStatus: text('eligibility_status').default('eligible').notNull(),
  eligibilitySnapshot: jsonb('eligibility_snapshot').default({}).notNull(),
  decisionNotes: text('decision_notes'),
  decidedByUserId: text('decided_by_user_id'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  companyLoanId: uuid('company_loan_id'),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
})

export const companyLoanPayments = pgTable('app_company_loan_payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  loanId: uuid('loan_id').notNull(),
  borrowerUserId: uuid('borrower_user_id').notNull(),
  paymentDate: date('payment_date').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  principalAmount: numeric('principal_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  interestAmount: numeric('interest_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  balanceAfter: numeric('balance_after', { precision: 14, scale: 2 }).default('0').notNull(),
  paymentMethod: text('payment_method'),
  reference: text('reference'),
  financeTransactionId: uuid('finance_transaction_id'),
  notes: text('notes'),
  recordedByUserId: text('recorded_by_user_id').notNull(),
  // Sent by the caller so that repeating the same repayment (a double click, a retry after a timeout) records it once.
  idempotencyKey: text('idempotency_key'),
  ...timestamps,
}, (table) => ({
  idempotencyUnique: unique('app_company_loan_payments_idempotency_unique').on(table.workspaceId, table.idempotencyKey),
}))
export const personalDebtPayments = pgTable('app_personal_debt_payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  liabilityId: text('liability_id').notNull(),
  paymentDate: date('payment_date').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  principalAmount: numeric('principal_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  interestAmount: numeric('interest_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  balanceAfter: numeric('balance_after', { precision: 14, scale: 2 }).default('0').notNull(),
  notes: text('notes'),
  ...timestamps,
})

// A relationship is the source of truth for money owed between two people.
// The borrower owes the lender. Each person sees the same relationship from their own side.
export const personalMoneyRelationships = pgTable('app_personal_money_relationships', {
  id: uuid('id').defaultRandom().primaryKey(),
  borrowerUserId: uuid('borrower_user_id').notNull(),
  lenderUserId: uuid('lender_user_id').notNull(),
  relationshipType: text('relationship_type').default('loan').notNull(),
  description: text('description').notNull(),
  originalAmount: numeric('original_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  remainingAmount: numeric('remaining_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  interestRate: numeric('interest_rate', { precision: 7, scale: 4 }).default('0').notNull(),
  status: text('status').default('active').notNull(),
  startDate: date('start_date'),
  dueDate: date('due_date'),
  notes: text('notes'),
  ...timestamps,
})

export const personalSettlements = pgTable('app_personal_settlements', {
  id: uuid('id').defaultRandom().primaryKey(),
  payerUserId: uuid('payer_user_id').notNull(),
  payeeUserId: uuid('payee_user_id').notNull(),
  paymentDate: date('payment_date').notNull(),
  totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').default('USD').notNull(),
  notes: text('notes'),
  ...timestamps,
})

export const personalSettlementAllocations = pgTable('app_personal_settlement_allocations', {
  id: uuid('id').defaultRandom().primaryKey(),
  settlementId: uuid('settlement_id').notNull(),
  relationshipId: uuid('relationship_id').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  principalAmount: numeric('principal_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  interestAmount: numeric('interest_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  createdAt: timestamps.createdAt,
})

export const personalProperties = pgTable('app_personal_properties', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  name: text('name').notNull(),
  propertyType: text('property_type').notNull(),
  location: text('location'),
  purchaseDate: date('purchase_date'),
  purchasePrice: numeric('purchase_price', { precision: 14, scale: 2 }).default('0').notNull(),
  currentValue: numeric('current_value', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  mortgageBalance: numeric('mortgage_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  monthlyPayment: numeric('monthly_payment', { precision: 14, scale: 2 }).default('0').notNull(),
  rentalIncome: numeric('rental_income', { precision: 14, scale: 2 }).default('0').notNull(),
  status: text('status').default('active').notNull(),
  notes: text('notes'),
  ...timestamps,
})


export const ownershipHistory = pgTable('app_ownership_history', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  ownerUserId: text('owner_user_id').notNull(),
  ownershipPercent: numeric('ownership_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  profitSharePercent: numeric('profit_share_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  votingPercent: numeric('voting_percent', { precision: 7, scale: 4 }).default('0').notNull(),
  effectiveFrom: date('effective_from').notNull(),
  effectiveTo: date('effective_to'),
  sourceAgreementId: uuid('source_agreement_id'),
  changeReason: text('change_reason'),
  status: text('status').default('active').notNull(),
  createdAt: timestamps.createdAt,
})

export const ownershipChangeRequests = pgTable('app_ownership_change_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  status: text('status').default('draft').notNull(),
  reason: text('reason'),
  effectiveDate: date('effective_date'),
  proposedOwnership: jsonb('proposed_ownership').default([]).notNull(),
  agreementId: uuid('agreement_id'),
  // The approval request that decides it, and when the new split was actually put into effect.
  approvalRequestId: uuid('approval_request_id'),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  statusCheck: check('app_ownership_change_requests_status_check', sql`${table.status} in ('draft', 'pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'applied')`),
}))

export const legalDocuments = pgTable('app_legal_documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  title: text('title').notNull(),
  documentType: text('document_type').notNull(),
  counterparty: text('counterparty'),
  status: text('status').default('draft').notNull(),
  effectiveDate: date('effective_date'),
  expirationDate: date('expiration_date'),
  currentVersionId: uuid('current_version_id'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
})

export const legalDocumentVersions = pgTable('app_legal_document_versions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  documentId: uuid('document_id').notNull(),
  versionLabel: text('version_label').notNull(),
  filePath: text('file_path').notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  fileSize: integer('file_size').default(0).notNull(),
  status: text('status').default('draft').notNull(),
  uploadedByUserId: text('uploaded_by_user_id').notNull(),
  notes: text('notes'),
  createdAt: timestamps.createdAt,
})

export const agreements = pgTable('app_agreements', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  documentId: uuid('document_id'),
  title: text('title').notNull(),
  agreementType: text('agreement_type').notNull(),
  status: text('status').default('draft').notNull(),
  effectiveDate: date('effective_date'),
  expirationDate: date('expiration_date'),
  signedDate: date('signed_date'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
})

export const agreementParties = pgTable('app_agreement_parties', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  agreementId: uuid('agreement_id').notNull(),
  userId: text('user_id'),
  partyName: text('party_name').notNull(),
  role: text('role').notNull(),
  createdAt: timestamps.createdAt,
})

export const agreementApprovals = pgTable('app_agreement_approvals', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  agreementId: uuid('agreement_id').notNull(),
  approverUserId: text('approver_user_id').notNull(),
  status: text('status').default('pending').notNull(),
  comments: text('comments'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
})

export const agreementSignatures = pgTable('app_agreement_signatures', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  agreementId: uuid('agreement_id').notNull(),
  signerUserId: text('signer_user_id'),
  signerName: text('signer_name').notNull(),
  status: text('status').default('pending').notNull(),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  signatureProvider: text('signature_provider'),
  signatureReference: text('signature_reference'),
  createdAt: timestamps.createdAt,
})

export const legalDocumentAuditLogs = pgTable('app_legal_document_audit_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  documentId: uuid('document_id'),
  agreementId: uuid('agreement_id'),
  actorUserId: text('actor_user_id'),
  action: text('action').notNull(),
  beforeData: jsonb('before_data'),
  afterData: jsonb('after_data'),
  createdAt: timestamps.createdAt,
})

// Company finance is workspace-scoped and separate from personal finance.
export const financeAccounts = pgTable('app_finance_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  accountType: text('account_type').default('bank').notNull(),
  currency: text('currency').default('USD').notNull(),
  openingBalance: numeric('opening_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  currentBalance: numeric('current_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  status: text('status').default('active').notNull(),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
})

export const financeTransactions = pgTable('app_finance_transactions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  accountId: uuid('account_id').notNull(),
  transactionType: text('transaction_type').notNull(),
  category: text('category'),
  description: text('description').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  transactionDate: date('transaction_date').notNull(),
  reference: text('reference'),
  projectId: uuid('project_id'),
  clientId: uuid('client_id'),
  createdByUserId: text('created_by_user_id').notNull(),
  status: text('status').default('posted').notNull(),
  metadata: jsonb('metadata').default({}).notNull(),
  ...timestamps,
})

export const financeExpenses = pgTable('app_finance_expenses', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  employeeUserId: text('employee_user_id'),
  projectId: uuid('project_id'),
  category: text('category').notNull(),
  description: text('description').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').default('USD').notNull(),
  expenseDate: date('expense_date').notNull(),
  receiptFilePath: text('receipt_file_path'),
  status: text('status').default('submitted').notNull(),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  rejectionReason: text('rejection_reason'),
  notes: text('notes'),
  ...timestamps,
})

export const expenseReceipts = pgTable('app_expense_receipts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  expenseId: uuid('expense_id').notNull(),
  fileName: text('file_name').notNull(),
  mediaType: text('media_type').notNull(),
  fileSizeBytes: integer('file_size_bytes').notNull(),
  sha256: text('sha256').notNull(),
  // Opaque reference into private storage; never sent to a client.
  storageRef: text('storage_ref').notNull(),
  uploadedByUserId: text('uploaded_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  expenseIndex: index('app_expense_receipts_expense_idx').on(table.workspaceId, table.expenseId),
  // The same file is attached to a claim once.
  fileUnique: unique('app_expense_receipts_file_unique').on(table.expenseId, table.sha256),
  sizeCheck: check('app_expense_receipts_size_check', sql`${table.fileSizeBytes} > 0`),
}))

export const financeInvoices = pgTable('app_finance_invoices', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  clientId: uuid('client_id'),
  projectId: uuid('project_id'),
  sourceDeliverableId: uuid('source_deliverable_id'),
  invoiceNumber: text('invoice_number').notNull(),
  issueDate: date('issue_date').notNull(),
  dueDate: date('due_date'),
  subtotal: numeric('subtotal', { precision: 14, scale: 2 }).default('0').notNull(),
  taxAmount: numeric('tax_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  totalAmount: numeric('total_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  paidAmount: numeric('paid_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  status: text('status').default('draft').notNull(),
  notes: text('notes'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  invoiceNumberUnique: unique('app_finance_invoices_workspace_number_unique').on(table.workspaceId, table.invoiceNumber),
 sourceDeliverableUnique: unique('app_finance_invoices_workspace_deliverable_unique').on(table.workspaceId, table.sourceDeliverableId),
}))

export const financePayments = pgTable('app_finance_payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  invoiceId: uuid('invoice_id'),
  accountId: uuid('account_id'),
  clientId: uuid('client_id'),
  projectId: uuid('project_id'),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').default('USD').notNull(),
  paymentDate: date('payment_date').notNull(),
  paymentMethod: text('payment_method'),
  reference: text('reference'),
  status: text('status').default('pending').notNull(),
  recordedByUserId: text('recorded_by_user_id').notNull(),
  notes: text('notes'),
  // The payment gateway's own id for this payment (a Stripe session, a bank reference). The same one can never be recorded twice.
  externalRef: text('external_ref'),
  ...timestamps,
}, (table) => ({
  externalRefUnique: uniqueIndex('app_finance_payments_external_ref_unique').on(table.workspaceId, table.externalRef).where(sql`${table.externalRef} is not null`),
}))

export const invoicePaymentLinks = pgTable('app_invoice_payment_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  invoiceId: uuid('invoice_id').notNull(),
  // stripe = a checkout page made here; other = a link from any other gateway, pasted in. Either way the client may pay by any means the page offers.
  provider: text('provider').notNull(),
  url: text('url').notNull(),
  label: text('label'),
  // What this link asks for (a deposit, the balance). Null on an outside link that takes whatever the invoice still owes.
  amount: numeric('amount', { precision: 14, scale: 2 }),
  currency: text('currency').notNull(),
  // The gateway's id for the page, so its payment notice can be tied back to this link.
  externalRef: text('external_ref'),
  status: text('status').default('active').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  invoiceIndex: index('app_invoice_payment_links_invoice_idx').on(table.workspaceId, table.invoiceId),
  refIndex: index('app_invoice_payment_links_ref_idx').on(table.externalRef),
  providerCheck: check('app_invoice_payment_links_provider_check', sql`${table.provider} in ('stripe', 'other')`),
  statusCheck: check('app_invoice_payment_links_status_check', sql`${table.status} in ('active', 'paid', 'cancelled')`),
}))

export const financeReconciliations = pgTable('app_finance_reconciliations', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  accountId: uuid('account_id').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  statementBalance: numeric('statement_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  systemBalance: numeric('system_balance', { precision: 14, scale: 2 }).default('0').notNull(),
  difference: numeric('difference', { precision: 14, scale: 2 }).default('0').notNull(),
  status: text('status').default('open').notNull(),
  reconciledByUserId: text('reconciled_by_user_id'),
  reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
  notes: text('notes'),
  ...timestamps,
})

export const financeTasks = pgTable('app_finance_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  assignedToUserId: text('assigned_to_user_id'),
  title: text('title').notNull(),
  description: text('description'),
  taskType: text('task_type').notNull(),
  priority: text('priority').default('normal').notNull(),
  status: text('status').default('pending').notNull(),
  dueDate: date('due_date'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
})

export const departments = pgTable('app_departments', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  code: text('code'),
  description: text('description'),
  managerUserId: text('manager_user_id'),
  status: text('status').default('active').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceNameUnique: unique('app_departments_workspace_name_unique').on(table.workspaceId, table.name),
}))

export const roles = pgTable('app_roles', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id'),
  name: text('name').notNull(),
  code: text('code').notNull(),
  description: text('description'),
  scope: text('scope').default('workspace').notNull(),
  isSystemRole: boolean('is_system_role').default(false).notNull(),
  status: text('status').default('active').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceCodeUnique: unique('app_roles_workspace_code_unique').on(table.workspaceId, table.code),
}))

export const permissions = pgTable('app_permissions', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  code: text('code').notNull(),
  module: text('module').notNull(),
  description: text('description'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  codeUnique: unique('app_permissions_code_unique').on(table.code),
}))

export const rolePermissions = pgTable('app_role_permissions', {
  id: uuid('id').defaultRandom().primaryKey(),
  roleId: uuid('role_id').notNull(),
  permissionId: uuid('permission_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  rolePermissionUnique: unique('app_role_permissions_role_permission_unique').on(
    table.roleId,
    table.permissionId,
  ),
}))

export const userRoles = pgTable('app_user_roles', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  roleId: uuid('role_id').notNull(),
  status: text('status').default('active').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceUserRoleUnique: unique('app_user_roles_workspace_user_role_unique').on(
    table.workspaceId,
    table.userId,
    table.roleId,
  ),
}))

/** One row per person who sees a reminder (the creator always has one). Per-person done state. */
export const reminderTargets = pgTable('app_reminder_targets', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  reminderId: uuid('reminder_id').notNull(),
  userId: text('user_id').notNull(),
  doneAt: timestamp('done_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  reminderUserUnique: unique('app_reminder_targets_reminder_user_unique').on(table.reminderId, table.userId),
  userIndex: index('app_reminder_targets_workspace_user_idx').on(table.workspaceId, table.userId),
  reminderForeignKey: foreignKey({
    name: 'app_reminder_targets_reminder_fk',
    columns: [table.reminderId],
    foreignColumns: [reminders.id],
  }).onDelete('cascade'),
}))

/** Team chat: channels (optionally default for everyone) and one-to-one direct messages. */
export const chats = pgTable('app_chats', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  kind: text('kind').notNull(),
  name: text('name'),
  isDefault: boolean('is_default').default(false).notNull(),
  /** For direct messages: the two member ids sorted and joined, so a pair has exactly one chat. */
  dmKey: text('dm_key'),
  createdByUserId: text('created_by_user_id'),
  ...timestamps,
}, (table) => ({
  dmUnique: unique('app_chats_workspace_dm_key_unique').on(table.workspaceId, table.dmKey),
  workspaceIndex: index('app_chats_workspace_idx').on(table.workspaceId),
}))

export const chatMembers = pgTable('app_chat_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  chatId: uuid('chat_id').notNull(),
  userId: text('user_id').notNull(),
  lastReadAt: timestamp('last_read_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  chatUserUnique: unique('app_chat_members_chat_user_unique').on(table.chatId, table.userId),
  userIndex: index('app_chat_members_workspace_user_idx').on(table.workspaceId, table.userId),
  chatForeignKey: foreignKey({
    name: 'app_chat_members_chat_fk',
    columns: [table.chatId],
    foreignColumns: [chats.id],
  }).onDelete('cascade'),
}))

export const chatMessages = pgTable('app_chat_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  chatId: uuid('chat_id').notNull(),
  authorUserId: text('author_user_id').notNull(),
  body: text('body').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  chatTimeIndex: index('app_chat_messages_chat_time_idx').on(table.chatId, table.createdAt),
  chatForeignKey: foreignKey({
    name: 'app_chat_messages_chat_fk',
    columns: [table.chatId],
    foreignColumns: [chats.id],
  }).onDelete('cascade'),
}))

/** Per-company message policy (check and balance on what staff share in chats and client threads). */
export const messagePolicies = pgTable('app_message_policies', {
  workspaceId: uuid('workspace_id').primaryKey(),
  rules: jsonb('rules').notNull(),
  mode: text('mode').default('flag').notNull(),
  alertRecipientUserIds: jsonb('alert_recipient_user_ids').default([]).notNull(),
  updatedByUserId: text('updated_by_user_id'),
  updatedAt: timestamps.updatedAt,
})

export const securityAlerts = pgTable('app_security_alerts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  source: text('source').notNull(),
  chatId: uuid('chat_id'),
  projectId: uuid('project_id'),
  messageId: uuid('message_id'),
  authorUserId: text('author_user_id').notNull(),
  ruleIds: jsonb('rule_ids').notNull(),
  severity: text('severity').notNull(),
  excerpt: text('excerpt').notNull(),
  blocked: boolean('blocked').default(false).notNull(),
  status: text('status').default('open').notNull(),
  reviewedByUserId: text('reviewed_by_user_id'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  workspaceStatusIndex: index('app_security_alerts_workspace_status_idx').on(table.workspaceId, table.status),
}))

/** A group (holding company / management group) that can view summaries of companies that grant it access. */
export const groups = pgTable('app_groups', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  status: text('status').default('active').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
})

export const groupMembers = pgTable('app_group_members', {
  id: uuid('id').defaultRandom().primaryKey(),
  groupId: uuid('group_id').notNull(),
  userId: text('user_id').notNull(),
  /** group_owner manages everything; group_admin sees summaries incl. payroll totals and may request links; group_viewer sees non-payroll summaries. */
  role: text('role').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  groupUserUnique: unique('app_group_members_group_user_unique').on(table.groupId, table.userId),
  userIndex: index('app_group_members_user_idx').on(table.userId),
  roleCheck: check('app_group_members_role_check', sql`${table.role} IN ('group_owner', 'group_admin', 'group_viewer')`),
  groupForeignKey: foreignKey({ name: 'app_group_members_group_fk', columns: [table.groupId], foreignColumns: [groups.id] }).onDelete('cascade'),
}))

/** A company's consent for a group to see its summaries. Only the company's owner can approve or revoke. */
export const groupCompanies = pgTable('app_group_companies', {
  id: uuid('id').defaultRandom().primaryKey(),
  groupId: uuid('group_id').notNull(),
  workspaceId: uuid('workspace_id').notNull(),
  status: text('status').default('pending').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  revokedByUserId: text('revoked_by_user_id'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  groupWorkspaceUnique: unique('app_group_companies_group_workspace_unique').on(table.groupId, table.workspaceId),
  workspaceIndex: index('app_group_companies_workspace_idx').on(table.workspaceId),
  statusCheck: check('app_group_companies_status_check', sql`${table.status} IN ('pending', 'active', 'revoked')`),
  groupForeignKey: foreignKey({ name: 'app_group_companies_group_fk', columns: [table.groupId], foreignColumns: [groups.id] }).onDelete('cascade'),
}))

/** Work items inside a project. Separation of duties: the reviewer cannot be the assignee. */
export const projectTasks = pgTable('app_project_tasks', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  title: text('title').notNull(),
  description: text('description'),
  assigneeUserId: text('assignee_user_id'),
  reviewerUserId: text('reviewer_user_id'),
  status: text('status').default('todo').notNull(),
  priority: text('priority').default('normal').notNull(),
  dueDate: date('due_date'),
  estimatedHours: numeric('estimated_hours', { precision: 8, scale: 2 }),
  createdByUserId: text('created_by_user_id').notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  projectIndex: index('app_project_tasks_project_idx').on(table.workspaceId, table.projectId),
  assigneeIndex: index('app_project_tasks_assignee_idx').on(table.workspaceId, table.assigneeUserId),
  statusCheck: check('app_project_tasks_status_check', sql`${table.status} IN ('todo', 'in_progress', 'in_review', 'changes_requested', 'done', 'cancelled')`),
  priorityCheck: check('app_project_tasks_priority_check', sql`${table.priority} IN ('low', 'normal', 'high', 'urgent')`),
  reviewerCheck: check('app_project_tasks_reviewer_check', sql`${table.reviewerUserId} IS NULL OR ${table.assigneeUserId} IS NULL OR ${table.reviewerUserId} <> ${table.assigneeUserId}`),
  projectForeignKey: foreignKey({ name: 'app_project_tasks_project_fk', columns: [table.projectId], foreignColumns: [projects.id] }).onDelete('cascade'),
}))

/** Something handed to the client. Moves through internal review, then client acceptance. */
export const projectDeliverables = pgTable('app_project_deliverables', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  taskId: uuid('task_id'),
  title: text('title').notNull(),
  description: text('description'),
  status: text('status').default('draft').notNull(),
  responsibleUserId: text('responsible_user_id'),
  reviewerUserId: text('reviewer_user_id'),
  dueDate: date('due_date'),
  currentVersion: integer('current_version').default(0).notNull(),
  clientVisibleVersion: integer('client_visible_version').default(0).notNull(),
  acceptedVersion: integer('accepted_version'),
  submittedAt: timestamp('submitted_at', { withTimezone: true }),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  acceptedByUserId: text('accepted_by_user_id'),
  // When and by whom the internal review was passed; cleared if the deliverable is sent back.
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  approvedByUserId: text('approved_by_user_id'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  projectIndex: index('app_project_deliverables_project_idx').on(table.workspaceId, table.projectId),
  statusCheck: check('app_project_deliverables_status_check', sql`${table.status} IN ('draft', 'internal_review', 'approved_for_submission', 'submitted', 'revision_requested', 'accepted', 'archived')`),
  reviewerCheck: check('app_project_deliverables_reviewer_check', sql`${table.reviewerUserId} IS NULL OR ${table.responsibleUserId} IS NULL OR ${table.reviewerUserId} <> ${table.responsibleUserId}`),
  clientVersionCheck: check('app_project_deliverables_client_version_check', sql`${table.clientVisibleVersion} <= ${table.currentVersion} AND (${table.acceptedVersion} IS NULL OR ${table.acceptedVersion} <= ${table.clientVisibleVersion})`),
  projectForeignKey: foreignKey({ name: 'app_project_deliverables_project_fk', columns: [table.projectId], foreignColumns: [projects.id] }).onDelete('cascade'),
}))

/** Every uploaded version is kept; the client acceptance refers to a specific version. */
export const deliverableVersions = pgTable('app_deliverable_versions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  deliverableId: uuid('deliverable_id').notNull(),
  version: integer('version').notNull(),
  fileName: text('file_name').notNull(),
  fileSizeBytes: integer('file_size_bytes'),
  storageRef: text('storage_ref'),
  sha256: text('sha256'),
  mediaType: text('media_type'),
  note: text('note'),
  uploadedByUserId: text('uploaded_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  versionUnique: unique('app_deliverable_versions_deliverable_version_unique').on(table.deliverableId, table.version),
  checksumCheck: check('app_deliverable_versions_sha256_check', sql`${table.sha256} IS NULL OR ${table.sha256} ~ '^[0-9a-f]{64}$'`),
  fileSizeCheck: check('app_deliverable_versions_file_size_check', sql`${table.fileSizeBytes} IS NULL OR ${table.fileSizeBytes} >= 0`),
  deliverableForeignKey: foreignKey({ name: 'app_deliverable_versions_deliverable_fk', columns: [table.deliverableId], foreignColumns: [projectDeliverables.id] }).onDelete('cascade'),
}))

/** Conversation on a project. audience 'internal' is staff only; 'client' is visible to the client's users. */
export const projectMessages = pgTable('app_project_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  deliverableId: uuid('deliverable_id'),
  authorUserId: text('author_user_id').notNull(),
  audience: text('audience').notNull(),
  kind: text('kind').default('message').notNull(),
  body: text('body').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  projectTimeIndex: index('app_project_messages_project_time_idx').on(table.projectId, table.createdAt),
  audienceCheck: check('app_project_messages_audience_check', sql`${table.audience} IN ('internal', 'client')`),
  kindCheck: check('app_project_messages_kind_check', sql`${table.kind} IN ('message', 'change_request', 'addendum', 'system')`),
  projectForeignKey: foreignKey({ name: 'app_project_messages_project_fk', columns: [table.projectId], foreignColumns: [projects.id] }).onDelete('cascade'),
}))

// A formal question on a project (a request for information). Either the client asks the company, or the company asks the client.
export const projectRfis = pgTable('app_project_rfis', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  number: integer('number').notNull(),
  direction: text('direction').notNull(),
  subject: text('subject').notNull(),
  question: text('question').notNull(),
  status: text('status').default('open').notNull(),
  dueDate: date('due_date'),
  // Who has to answer. For a client question this is the staff member responsible; for a company question it is empty (any client user on the project can answer).
  assigneeUserId: text('assignee_user_id'),
  raisedByUserId: text('raised_by_user_id').notNull(),
  response: text('response'),
  respondedByUserId: text('responded_by_user_id'),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  projectIndex: index('app_project_rfis_project_idx').on(table.workspaceId, table.projectId),
  numberUnique: uniqueIndex('app_project_rfis_number_unique').on(table.projectId, table.number),
  directionCheck: check('app_project_rfis_direction_check', sql`${table.direction} IN ('from_client', 'to_client')`),
  statusCheck: check('app_project_rfis_status_check', sql`${table.status} IN ('open', 'answered', 'closed')`),
  projectForeignKey: foreignKey({ name: 'app_project_rfis_project_fk', columns: [table.projectId], foreignColumns: [projects.id] }).onDelete('cascade'),
}))

// An agreement with a client: its terms, value and dates, and where it stands (draft, sent, signed, active, ended).
export const contracts = pgTable('app_contracts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  clientId: uuid('client_id'),
  projectId: uuid('project_id'),
  contractNumber: text('contract_number'),
  title: text('title').notNull(),
  status: text('status').default('draft').notNull(),
  value: numeric('value', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  startDate: date('start_date'),
  endDate: date('end_date'),
  terms: text('terms'),
  signedAt: timestamp('signed_at', { withTimezone: true }),
  signedByName: text('signed_by_name'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_contracts_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_contracts_status_check', sql`${table.status} IN ('draft', 'sent', 'signed', 'active', 'completed', 'terminated')`),
  valueCheck: check('app_contracts_value_check', sql`${table.value} >= 0`),
  datesCheck: check('app_contracts_dates_check', sql`${table.endDate} IS NULL OR ${table.startDate} IS NULL OR ${table.endDate} >= ${table.startDate}`),
}))

// The company's emergency (reserve) fund: one ring-fenced account, a target in months of running costs, and the least it should ever fall to.
export const reserveFunds = pgTable('app_reserve_funds', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  accountId: uuid('account_id').notNull(),
  targetMonths: numeric('target_months', { precision: 5, scale: 1 }).default('6').notNull(),
  minimumMonths: numeric('minimum_months', { precision: 5, scale: 1 }).default('3').notNull(),
  // Monthly running cost to plan against. Empty = worked out from the last three months of money paid out.
  monthlyCostOverride: numeric('monthly_cost_override', { precision: 14, scale: 2 }),
  updatedByUserId: text('updated_by_user_id'),
  ...timestamps,
}, (table) => ({
  workspaceUnique: unique('app_reserve_funds_workspace_unique').on(table.workspaceId),
  monthsCheck: check('app_reserve_funds_months_check', sql`${table.targetMonths} > 0 AND ${table.minimumMonths} > 0 AND ${table.minimumMonths} <= ${table.targetMonths}`),
}))

// Taking money out of the reserve is an approval (type reserve_drawdown); this row is what the approval carries out.
export const reserveDrawdowns = pgTable('app_reserve_drawdowns', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  fromAccountId: uuid('from_account_id').notNull(),
  toAccountId: uuid('to_account_id').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  reason: text('reason').notNull(),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  journalEntryId: uuid('journal_entry_id'),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_reserve_drawdowns_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_reserve_drawdowns_status_check', sql`${table.status} IN ('pending', 'completed', 'rejected', 'cancelled', 'needs_revision')`),
  amountCheck: check('app_reserve_drawdowns_amount_check', sql`${table.amount} > 0`),
}))

// The phone and tablet app. Each install of the app is a device; each sign-in on a device is a session with its own short-lived access token and a
// rotating refresh token. Tokens are stored only as hashes. Revoking a device ends its sessions at once.
export const mobileDevices = pgTable('app_mobile_devices', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  installId: text('install_id').notNull(),
  name: text('name').notNull(),
  platform: text('platform').notNull(),
  osVersion: text('os_version'),
  appVersion: text('app_version'),
  pushToken: text('push_token'),
  pushProvider: text('push_provider'),
  // What the app reported about its own device (rooted, jailbroken, debugger). Advisory: the app can be lied to or modified.
  integrity: jsonb('integrity').default({}).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  lastIp: text('last_ip'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  ...timestamps,
}, (table) => ({
  installUnique: unique('app_mobile_devices_user_install_unique').on(table.userId, table.installId),
  platformCheck: check('app_mobile_devices_platform_check', sql`${table.platform} IN ('ios', 'android')`),
}))

export const mobileSessions = pgTable('app_mobile_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  accessTokenHash: text('access_token_hash').notNull(),
  accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }).notNull(),
  refreshTokenHash: text('refresh_token_hash').notNull(),
  refreshExpiresAt: timestamp('refresh_expires_at', { withTimezone: true }).notNull(),
  // The refresh token that was just replaced. Presenting it again means a copy was stolen, so the whole session is ended.
  previousRefreshHash: text('previous_refresh_hash'),
  // The sign-in can never be refreshed past this moment: after it the person must enter their password again.
  absoluteExpiresAt: timestamp('absolute_expires_at', { withTimezone: true }).notNull(),
  stepUpAt: timestamp('step_up_at', { withTimezone: true }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  revokedReason: text('revoked_reason'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  accessUnique: unique('app_mobile_sessions_access_unique').on(table.accessTokenHash),
  refreshUnique: unique('app_mobile_sessions_refresh_unique').on(table.refreshTokenHash),
  deviceIndex: index('app_mobile_sessions_device_idx').on(table.deviceId),
  deviceForeignKey: foreignKey({ name: 'app_mobile_sessions_device_fk', columns: [table.deviceId], foreignColumns: [mobileDevices.id] }).onDelete('cascade'),
}))

// A person's own Google or Microsoft account, connected so the app can send email as them and save reports to their Drive or OneDrive.
// Tokens are encrypted at rest; only the smallest permissions are asked for. Disconnecting removes the tokens and revokes them at the provider.
export const connectedAccounts = pgTable('app_connected_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id').notNull(),
  provider: text('provider').notNull(),
  accountEmail: text('account_email').notNull(),
  features: jsonb('features').default([]).notNull(),
  scopes: text('scopes').notNull(),
  accessTokenEnc: text('access_token_enc'),
  refreshTokenEnc: text('refresh_token_enc'),
  accessExpiresAt: timestamp('access_expires_at', { withTimezone: true }),
  status: text('status').default('active').notNull(),
  lastError: text('last_error'),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  disconnectedAt: timestamp('disconnected_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  accountUnique: unique('app_connected_accounts_unique').on(table.workspaceId, table.userId, table.provider, table.accountEmail),
  userIndex: index('app_connected_accounts_user_idx').on(table.workspaceId, table.userId),
  providerCheck: check('app_connected_accounts_provider_check', sql`${table.provider} IN ('google', 'microsoft')`),
  statusCheck: check('app_connected_accounts_status_check', sql`${table.status} IN ('active', 'needs_reconnect', 'disconnected')`),
}))

// One row per "Connect" tap, kept for ten minutes, used once. The state is stored hashed; the PKCE secret is encrypted.
export const oauthStates = pgTable('app_oauth_states', {
  id: uuid('id').defaultRandom().primaryKey(),
  stateHash: text('state_hash').notNull(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id').notNull(),
  provider: text('provider').notNull(),
  features: jsonb('features').default([]).notNull(),
  codeVerifierEnc: text('code_verifier_enc').notNull(),
  appRedirect: text('app_redirect'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  stateUnique: unique('app_oauth_states_state_unique').on(table.stateHash),
}))

// A live link to a company bank through an open-banking provider (Plaid). New transactions are pulled in on a schedule and land in the payment history
// as evidence (never posted to the books until someone with finance rights matches them). The provider's access token is encrypted at rest.
export const bankLinks = pgTable('app_bank_links', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  provider: text('provider').default('plaid').notNull(),
  connectionId: uuid('connection_id'),
  institutionName: text('institution_name'),
  linkTokenEnc: text('link_token_enc'),
  accessTokenEnc: text('access_token_enc'),
  itemId: text('item_id'),
  cursor: text('cursor'),
  status: text('status').default('pending').notNull(),
  lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
  lastError: text('last_error'),
  lastAdded: integer('last_added'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_bank_links_workspace_idx').on(table.workspaceId, table.status),
  providerCheck: check('app_bank_links_provider_check', sql`${table.provider} IN ('plaid')`),
  statusCheck: check('app_bank_links_status_check', sql`${table.status} IN ('pending', 'active', 'needs_reconnect', 'disconnected')`),
}))

// What each person wants to hear about, per kind of notice and per way of hearing it (in the app, as a push to their phone, by email).
// No row means everything is on. Choices are per company, because the same person can belong to several.
export const notificationPreferences = pgTable('app_notification_preferences', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: uuid('user_id').notNull(),
  category: text('category').notNull(),
  inApp: boolean('in_app').default(true).notNull(),
  push: boolean('push').default(true).notNull(),
  email: boolean('email').default(true).notNull(),
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  unique: unique('app_notification_preferences_unique').on(table.workspaceId, table.userId, table.category),
}))

export const telephonyConnections = pgTable('app_telephony_connections', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  provider: text('provider').notNull(),
  label: text('label').notNull(),
  status: text('status').default('pending').notNull(),
  // Only the SHA-256 of the unguessable webhook token is stored; the token itself is shown once.
  webhookTokenHash: text('webhook_token_hash').notNull(),
  // AES-256-GCM ciphertext (see server/telephony/crypto.ts). Never returned by any API.
  webhookSecretEncrypted: text('webhook_secret_encrypted'),
  defaultOwnerUserId: text('default_owner_user_id'),
  lastWebhookAt: timestamp('last_webhook_at', { withTimezone: true }),
  lastWebhookError: text('last_webhook_error'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  tokenUnique: unique('app_telephony_connections_token_unique').on(table.webhookTokenHash),
  workspaceIndex: index('app_telephony_connections_workspace_idx').on(table.workspaceId),
  providerCheck: check('app_telephony_connections_provider_check', sql`${table.provider} in ('quo', 'callhippo', 'google_voice', 'generic_webhook', 'manual')`),
  statusCheck: check('app_telephony_connections_status_check', sql`${table.status} in ('pending', 'active', 'disabled')`),
}))

export const telephonyCalls = pgTable('app_telephony_calls', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  connectionId: uuid('connection_id'),
  leadId: uuid('lead_id'),
  ownerUserId: text('owner_user_id'),
  provider: text('provider').notNull(),
  providerCallId: text('provider_call_id'),
  direction: text('direction').notNull(),
  fromNumber: text('from_number'),
  toNumber: text('to_number'),
  // The number that identifies the other party, normalised to E.164 when possible.
  externalNumber: text('external_number'),
  status: text('status').default('initiated').notNull(),
  source: text('source').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }),
  answeredAt: timestamp('answered_at', { withTimezone: true }),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  durationSeconds: integer('duration_seconds'),
  disposition: text('disposition'),
  notes: text('notes'),
  recordingUrl: text('recording_url'),
  errorDetail: text('error_detail'),
  ...timestamps,
}, (table) => ({
  providerCallUnique: unique('app_telephony_calls_provider_call_unique').on(table.workspaceId, table.provider, table.providerCallId),
  leadIndex: index('app_telephony_calls_lead_idx').on(table.workspaceId, table.leadId, table.createdAt),
  ownerIndex: index('app_telephony_calls_owner_idx').on(table.workspaceId, table.ownerUserId, table.createdAt),
  directionCheck: check('app_telephony_calls_direction_check', sql`${table.direction} in ('inbound', 'outbound')`),
  statusCheck: check('app_telephony_calls_status_check', sql`${table.status} in ('initiated', 'ringing', 'in_progress', 'completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled')`),
  sourceCheck: check('app_telephony_calls_source_check', sql`${table.source} in ('dial_link', 'manual', 'webhook')`),
  durationCheck: check('app_telephony_calls_duration_check', sql`${table.durationSeconds} is null or ${table.durationSeconds} >= 0`),
}))

// One row per webhook event ever accepted; the unique key makes redelivery a no-op.
export const telephonyWebhookEvents = pgTable('app_telephony_webhook_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  connectionId: uuid('connection_id').notNull(),
  eventKey: text('event_key').notNull(),
  eventType: text('event_type'),
  receivedAt: timestamp('received_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  eventUnique: unique('app_telephony_webhook_events_unique').on(table.connectionId, table.eventKey),
}))

export const telephonyDoNotCall = pgTable('app_telephony_do_not_call', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  phoneE164: text('phone_e164').notNull(),
  reason: text('reason'),
  addedByUserId: text('added_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  phoneUnique: unique('app_telephony_do_not_call_unique').on(table.workspaceId, table.phoneE164),
}))

// ---------------------------------------------------------------------------------------------
// Commission engine. Policies are append-only (a change is a new row that closes the old one) and
// every commission row copies the rate it was calculated with, so history never moves.
export const commissionPolicies = pgTable('app_commission_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  kind: text('kind').notNull(),
  name: text('name').notNull(),
  // Percentage with three decimals, e.g. 10.000 means 10%.
  ratePercent: numeric('rate_percent', { precision: 6, scale: 3 }).notNull(),
  basis: text('basis').default('collected_net_of_tax').notNull(),
  // Repeat commission only: stop paying this many months after the first engagement was acquired. Null = no limit.
  repeatWindowMonths: integer('repeat_window_months'),
  // Half-open interval [effectiveFrom, effectiveTo).
  effectiveFrom: date('effective_from').notNull(),
  effectiveTo: date('effective_to'),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  lookupIndex: index('app_commission_policies_lookup_idx').on(table.workspaceId, table.kind, table.effectiveFrom),
  kindCheck: check('app_commission_policies_kind_check', sql`${table.kind} in ('new_client', 'repeat_client')`),
  basisCheck: check('app_commission_policies_basis_check', sql`${table.basis} in ('collected_net_of_tax')`),
  rateCheck: check('app_commission_policies_rate_check', sql`${table.ratePercent} >= 0 and ${table.ratePercent} <= 100`),
  windowCheck: check('app_commission_policies_window_check', sql`${table.repeatWindowMonths} is null or ${table.repeatWindowMonths} > 0`),
  intervalCheck: check('app_commission_policies_interval_check', sql`${table.effectiveTo} is null or ${table.effectiveTo} > ${table.effectiveFrom}`),
}))

// The canonical "who won this client" record, written once at the first conversion.
export const clientAcquisitions = pgTable('app_client_acquisitions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  clientId: uuid('client_id').notNull(),
  leadId: uuid('lead_id'),
  acquirerUserId: text('acquirer_user_id').notNull(),
  accountManagerUserId: text('account_manager_user_id').notNull(),
  firstProjectId: uuid('first_project_id').notNull(),
  // review_required = the lead changed hands with a commission-review flag that nobody has resolved yet.
  attributionStatus: text('attribution_status').default('confirmed').notNull(),
  acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
  resolvedByUserId: text('resolved_by_user_id'),
  resolutionReason: text('resolution_reason'),
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  clientUnique: unique('app_client_acquisitions_client_unique').on(table.workspaceId, table.clientId),
  statusCheck: check('app_client_acquisitions_status_check', sql`${table.attributionStatus} in ('confirmed', 'review_required')`),
}))

export const commissions = pgTable('app_commissions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  paymentId: uuid('payment_id').notNull(),
  invoiceId: uuid('invoice_id'),
  projectId: uuid('project_id'),
  clientId: uuid('client_id').notNull(),
  kind: text('kind').notNull(),
  recipientUserId: text('recipient_user_id').notNull(),
  policyId: uuid('policy_id').notNull(),
  ratePercent: numeric('rate_percent', { precision: 6, scale: 3 }).notNull(),
  basis: text('basis').notNull(),
  baseAmount: numeric('base_amount', { precision: 14, scale: 2 }).notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  status: text('status').notNull(),
  statusNote: text('status_note'),
  approvedByUserId: text('approved_by_user_id'),
  approvedAt: timestamp('approved_at', { withTimezone: true }),
  paidByUserId: text('paid_by_user_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  payoutReference: text('payout_reference'),
  ...timestamps,
}, (table) => ({
  // One commission per payment and kind: retried or duplicated events cannot pay twice.
  paymentKindUnique: unique('app_commissions_payment_kind_unique').on(table.workspaceId, table.paymentId, table.kind),
  recipientIndex: index('app_commissions_recipient_idx').on(table.workspaceId, table.recipientUserId, table.status),
  statusIndex: index('app_commissions_status_idx').on(table.workspaceId, table.status, table.createdAt),
  kindCheck: check('app_commissions_kind_check', sql`${table.kind} in ('new_client', 'repeat_client')`),
  statusCheck: check('app_commissions_status_check', sql`${table.status} in ('estimated', 'pending_eligibility', 'approved', 'payable', 'paid', 'reversed', 'disputed')`),
  amountCheck: check('app_commissions_amount_check', sql`${table.amount} >= 0 and ${table.baseAmount} >= 0`),
  currencyCheck: check('app_commissions_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const commissionEvents = pgTable('app_commission_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  commissionId: uuid('commission_id').notNull(),
  fromStatus: text('from_status'),
  toStatus: text('to_status').notNull(),
  actorUserId: text('actor_user_id'),
  note: text('note'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  commissionIndex: index('app_commission_events_commission_idx').on(table.workspaceId, table.commissionId, table.createdAt),
}))

// ---------------------------------------------------------------------------------------------
// Project operations: start rules, working calendar, project event history and time tracking.
export const projectSettings = pgTable('app_project_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  // none = no gate. deposit/full_payment are checked against payments actually collected on the project's invoices.
  startRule: text('start_rule').default('none').notNull(),
  depositPercent: numeric('deposit_percent', { precision: 5, scale: 2 }),
  // 0 = Sunday ... 6 = Saturday
  workingDays: jsonb('working_days').default([1, 2, 3, 4, 5]).notNull(),
  holidays: jsonb('holidays').default([]).notNull(),
  timezone: text('timezone').default('UTC').notNull(),
  // Quality and delivery policy.
  qaRequired: boolean('qa_required').default(false).notNull(),
  notifyClientsByEmail: boolean('notify_clients_by_email').default(true).notNull(),
  // Days after delivery before managers are alerted that the client has not responded. Null = no alert. Nothing is ever auto-accepted.
  acceptanceReminderDays: integer('acceptance_reminder_days'),
  // Working days a project is given to deliver once it starts (set when it starts and has no due date). Null = none.
  deliveryDays: integer('delivery_days'),
  // After delivery, how often (days) a client with money still owing is reminded to pay. Null = no payment reminders.
  paymentReminderDays: integer('payment_reminder_days'),
  // Also text the client (SMS) when their work is delivered or a payment is due.
  smsClients: boolean('sms_clients').default(false).notNull(),
  remindClients: boolean('remind_clients').default(false).notNull(),
  // The file types this company accepts for deliverables, as a list of extensions. Null means the standard list.
  allowedFileExtensions: jsonb('allowed_file_extensions'),
  // The company's own words for project, deliverable, client, RFI and contract (see server/projects/terminology.ts). Null = the standard words.
  terminology: jsonb('terminology'),
  updatedByUserId: text('updated_by_user_id'),
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  workspaceUnique: unique('app_project_settings_workspace_unique').on(table.workspaceId),
  ruleCheck: check('app_project_settings_rule_check', sql`${table.startRule} in ('none', 'deposit', 'full_payment', 'purchase_order', 'credit_terms')`),
  depositCheck: check('app_project_settings_deposit_check', sql`(${table.startRule} <> 'deposit') or (${table.depositPercent} is not null and ${table.depositPercent} > 0 and ${table.depositPercent} <= 100)`),
}))

// Append-only history of significant project decisions: activation, overrides, purchase orders, credit approval, assignment.
export const projectEvents = pgTable('app_project_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  eventType: text('event_type').notNull(),
  actorUserId: text('actor_user_id'),
  subjectUserId: text('subject_user_id'),
  detail: jsonb('detail').default({}).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  projectIndex: index('app_project_events_project_idx').on(table.workspaceId, table.projectId, table.createdAt),
  typeCheck: check('app_project_events_type_check', sql`${table.eventType} in ('activated', 'activation_override', 'purchase_order_recorded', 'credit_approved', 'assigned', 'queued')`),
}))

// A timer. Elapsed time is always computed on the server from timestamps, never from a browser counter.
export const timeEntries = pgTable('app_time_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  projectId: uuid('project_id').notNull(),
  taskId: uuid('task_id'),
  note: text('note'),
  status: text('status').default('running').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  // Set while running; null while paused or stopped.
  lastResumedAt: timestamp('last_resumed_at', { withTimezone: true }),
  accumulatedSeconds: integer('accumulated_seconds').default(0).notNull(),
  stoppedAt: timestamp('stopped_at', { withTimezone: true }),
  // Set the first time a manager corrects the time, so the original value is never lost.
  originalSeconds: integer('original_seconds'),
  approvalStatus: text('approval_status').default('open').notNull(),
  reviewedByUserId: text('reviewed_by_user_id'),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
  reviewNote: text('review_note'),
  // Tracking time says nothing about billing or payroll; both are separate decisions.
  billable: boolean('billable').default(false).notNull(),
  ...timestamps,
}, (table) => ({
  // At most one running or paused timer per person: timers cannot overlap.
  oneActivePerUser: uniqueIndex('app_time_entries_one_active_idx').on(table.workspaceId, table.userId).where(sql`${table.status} in ('running', 'paused')`),
  userIndex: index('app_time_entries_user_idx').on(table.workspaceId, table.userId, table.startedAt),
  projectIndex: index('app_time_entries_project_idx').on(table.workspaceId, table.projectId),
  statusCheck: check('app_time_entries_status_check', sql`${table.status} in ('running', 'paused', 'stopped')`),
  approvalCheck: check('app_time_entries_approval_check', sql`${table.approvalStatus} in ('open', 'submitted', 'approved', 'rejected')`),
  secondsCheck: check('app_time_entries_seconds_check', sql`${table.accumulatedSeconds} >= 0`),
  runningCheck: check('app_time_entries_running_check', sql`(${table.status} = 'running') = (${table.lastResumedAt} is not null)`),
}))

// ---------------------------------------------------------------------------------------------
// Background work. A job is a durable row: it survives restarts, is claimed by exactly one worker, retries with
// backoff, and the unique dedupe key makes "enqueue the same thing twice" a no-op.
export const jobs = pgTable('app_jobs', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id'),
  kind: text('kind').notNull(),
  dedupeKey: text('dedupe_key').notNull(),
  payload: jsonb('payload').default({}).notNull(),
  // blocked = cannot run until someone fixes configuration (for example no email provider); never retried automatically.
  status: text('status').default('queued').notNull(),
  attempts: integer('attempts').default(0).notNull(),
  maxAttempts: integer('max_attempts').default(5).notNull(),
  runAt: timestamp('run_at', { withTimezone: true }).defaultNow().notNull(),
  lockedAt: timestamp('locked_at', { withTimezone: true }),
  lastError: text('last_error'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  dedupeUnique: unique('app_jobs_dedupe_unique').on(table.dedupeKey),
  dueIndex: index('app_jobs_due_idx').on(table.status, table.runAt),
  workspaceIndex: index('app_jobs_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_jobs_status_check', sql`${table.status} in ('queued', 'running', 'succeeded', 'failed', 'dead', 'blocked')`),
  attemptsCheck: check('app_jobs_attempts_check', sql`${table.attempts} >= 0 and ${table.maxAttempts} >= 1`),
}))

// When each recurring scan last ran, so a stopped scheduler is visible instead of silent.
export const schedulerRuns = pgTable('app_scheduler_runs', {
  name: text('name').primaryKey(),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }).notNull(),
  lastDurationMs: integer('last_duration_ms'),
  lastResult: jsonb('last_result').default({}).notNull(),
  lastError: text('last_error'),
})

// ---------------------------------------------------------------------------------------------
// Quality review and delivery. Templates are the company's review standards; a review snapshots a template's items so editing the
// template later never changes a review in progress. Defects are structured findings that must be fixed and independently verified.
export const qaTemplates = pgTable('app_qa_templates', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  description: text('description'),
  // [{ id, text, required }]
  items: jsonb('items').default([]).notNull(),
  active: boolean('active').default(true).notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  nameUnique: unique('app_qa_templates_workspace_name_unique').on(table.workspaceId, table.name),
}))

export const deliverableReviews = pgTable('app_deliverable_reviews', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  deliverableId: uuid('deliverable_id').notNull(),
  version: integer('version').notNull(),
  templateId: uuid('template_id'),
  templateName: text('template_name'),
  // [{ id, text, required, result: 'pending'|'pass'|'fail'|'na', note }]
  items: jsonb('items').default([]).notNull(),
  reviewerUserId: text('reviewer_user_id').notNull(),
  status: text('status').default('in_progress').notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  oneReviewPerVersion: unique('app_deliverable_reviews_version_unique').on(table.deliverableId, table.version),
  statusCheck: check('app_deliverable_reviews_status_check', sql`${table.status} in ('in_progress', 'passed', 'failed')`),
}))

export const deliverableDefects = pgTable('app_deliverable_defects', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  deliverableId: uuid('deliverable_id').notNull(),
  reviewId: uuid('review_id'),
  reviewItemId: text('review_item_id'),
  foundInVersion: integer('found_in_version').notNull(),
  description: text('description').notNull(),
  severity: text('severity').default('major').notNull(),
  status: text('status').default('open').notNull(),
  foundByUserId: text('found_by_user_id').notNull(),
  fixedInVersion: integer('fixed_in_version'),
  fixedByUserId: text('fixed_by_user_id'),
  fixNote: text('fix_note'),
  verifiedByUserId: text('verified_by_user_id'),
  waivedByUserId: text('waived_by_user_id'),
  resolutionNote: text('resolution_note'),
  ...timestamps,
}, (table) => ({
  deliverableIndex: index('app_deliverable_defects_deliverable_idx').on(table.workspaceId, table.deliverableId, table.status),
  // The same failed checklist item of the same review is recorded once.
  reviewItemUnique: unique('app_deliverable_defects_review_item_unique').on(table.reviewId, table.reviewItemId),
  severityCheck: check('app_deliverable_defects_severity_check', sql`${table.severity} in ('minor', 'major', 'critical')`),
  statusCheck: check('app_deliverable_defects_status_check', sql`${table.status} in ('open', 'fixed', 'verified', 'waived')`),
}))

// One row each time a deliverable is handed to the client.
export const deliveries = pgTable('app_deliveries', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  deliverableId: uuid('deliverable_id').notNull(),
  version: integer('version').notNull(),
  publishedByUserId: text('published_by_user_id').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).defaultNow().notNull(),
}, (table) => ({
  deliverableIndex: index('app_deliveries_deliverable_idx').on(table.workspaceId, table.deliverableId, table.publishedAt),
}))

// What happened to a delivery. Each fact is recorded separately: an email being sent is not the client having seen it, and
// neither is the client having accepted it.
export const deliveryEvents = pgTable('app_delivery_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  deliveryId: uuid('delivery_id').notNull(),
  eventType: text('event_type').notNull(),
  actorUserId: text('actor_user_id'),
  detail: jsonb('detail').default({}).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  deliveryIndex: index('app_delivery_events_delivery_idx').on(table.workspaceId, table.deliveryId, table.createdAt),
  typeCheck: check('app_delivery_events_type_check', sql`${table.eventType} in ('published', 'email_sent', 'viewed', 'downloaded', 'accepted', 'revision_requested', 'reminder_sent')`),
}))

// ---------------------------------------------------------------------------------------------
// Unified approval engine. One engine for every kind of request (payments, loans, donations, ownership changes...).
// Policies are immutable and versioned; a request keeps a snapshot of the policy that applied when it was submitted.
export const approvalPolicies = pgTable('app_approval_policies', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestType: text('request_type').notNull(),
  name: text('name').notNull(),
  version: integer('version').default(1).notNull(),
  status: text('status').default('active').notNull(),
  // single = one of the eligible approvers; n_of_m = requiredCount distinct approvers; majority = more than half of eligible;
  // unanimous = every eligible approver; sequential = each stage in order (stages).
  mode: text('mode').notNull(),
  requiredCount: integer('required_count'),
  // Who may approve: any of these roles and/or these specific people. Never the requester or beneficiary unless allowed below.
  eligibleRoles: jsonb('eligible_roles').default([]).notNull(),
  eligibleUserIds: jsonb('eligible_user_ids').default([]).notNull(),
  // [{ name, roles: [], userIds: [], required: number | 'all' }] for mode = sequential
  stages: jsonb('stages').default([]).notNull(),
  // The policy applies to requests whose amount is in [amountMin, amountMax). Null = no bound. Category null = any.
  amountMin: numeric('amount_min', { precision: 16, scale: 2 }),
  amountMax: numeric('amount_max', { precision: 16, scale: 2 }),
  // The currency the amount limits are written in. A request in another currency never matches a policy with limits.
  currency: text('currency'),
  category: text('category'),
  riskClass: text('risk_class').default('standard').notNull(),
  allowRequesterApprove: boolean('allow_requester_approve').default(false).notNull(),
  allowBeneficiaryApprove: boolean('allow_beneficiary_approve').default(false).notNull(),
  deadlineHours: integer('deadline_hours'),
  reminderHoursBefore: jsonb('reminder_hours_before').default([]).notNull(),
  // What happens when the deadline passes without a decision. NEVER counts silence as approval.
  timeoutBehavior: text('timeout_behavior').default('escalate').notNull(),
  escalationUserIds: jsonb('escalation_user_ids').default([]).notNull(),
  // People who become eligible approvers when the request is escalated.
  backupUserIds: jsonb('backup_user_ids').default([]).notNull(),
  // Only for low-risk, pre-authorised routine operations: after the deadline, continue if at least this many people approved.
  preAuthorizedContinue: boolean('pre_authorized_continue').default(false).notNull(),
  continueMinApprovals: integer('continue_min_approvals').default(1).notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  versionUnique: unique('app_approval_policies_version_unique').on(table.workspaceId, table.requestType, table.name, table.version),
  lookupIndex: index('app_approval_policies_lookup_idx').on(table.workspaceId, table.requestType, table.status),
  statusCheck: check('app_approval_policies_status_check', sql`${table.status} in ('active', 'superseded')`),
  modeCheck: check('app_approval_policies_mode_check', sql`${table.mode} in ('single', 'n_of_m', 'majority', 'unanimous', 'sequential')`),
  riskCheck: check('app_approval_policies_risk_check', sql`${table.riskClass} in ('low', 'standard', 'high', 'critical')`),
  timeoutCheck: check('app_approval_policies_timeout_check', sql`${table.timeoutBehavior} in ('escalate', 'expire', 'continue')`),
  // Continuing without full approval is only ever allowed for low-risk operations that were pre-authorised in the policy.
  continueCheck: check('app_approval_policies_continue_check', sql`${table.timeoutBehavior} <> 'continue' or (${table.riskClass} = 'low' and ${table.preAuthorizedContinue})`),
  currencyCheck: check('app_approval_policies_currency_check', sql`${table.currency} is null or ${table.currency} ~ '^[A-Z]{3}$'`),
  limitsNeedCurrencyCheck: check('app_approval_policies_limits_currency_check', sql`(${table.amountMin} is null and ${table.amountMax} is null) or ${table.currency} is not null`),
  boundsCheck: check('app_approval_policies_bounds_check', sql`${table.amountMax} is null or ${table.amountMin} is null or ${table.amountMax} > ${table.amountMin}`),
}))

export const approvalRequests = pgTable('app_approval_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestType: text('request_type').notNull(),
  title: text('title').notNull(),
  linkedEntityType: text('linked_entity_type'),
  linkedEntityId: text('linked_entity_id'),
  requesterUserId: text('requester_user_id').notNull(),
  beneficiaryUserId: text('beneficiary_user_id'),
  amount: numeric('amount', { precision: 16, scale: 2 }),
  currency: text('currency'),
  category: text('category'),
  justification: text('justification'),
  policyId: uuid('policy_id').notNull(),
  // Everything needed to evaluate this request exactly as it was when submitted: policy, version, eligible approvers per stage.
  policySnapshot: jsonb('policy_snapshot').notNull(),
  state: text('state').default('pending').notNull(),
  // Approval is not execution: a request can be approved and its action not yet (or never) carried out.
  executionState: text('execution_state').default('not_started').notNull(),
  executionNote: text('execution_note'),
  currentStage: integer('current_stage').default(0).notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).defaultNow().notNull(),
  deadlineAt: timestamp('deadline_at', { withTimezone: true }),
  escalatedAt: timestamp('escalated_at', { withTimezone: true }),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  // How it was approved: 'votes' (the normal way) or 'policy_continuation' (low-risk pre-authorised, after the deadline).
  approvalBasis: text('approval_basis'),
  idempotencyKey: text('idempotency_key'),
  ...timestamps,
}, (table) => ({
  stateIndex: index('app_approval_requests_state_idx').on(table.workspaceId, table.state, table.deadlineAt),
  requesterIndex: index('app_approval_requests_requester_idx').on(table.workspaceId, table.requesterUserId),
  linkedIndex: index('app_approval_requests_linked_idx').on(table.workspaceId, table.linkedEntityType, table.linkedEntityId),
  idempotencyUnique: unique('app_approval_requests_idempotency_unique').on(table.workspaceId, table.idempotencyKey),
  stateCheck: check('app_approval_requests_state_check', sql`${table.state} in ('pending', 'approved', 'rejected', 'cancelled', 'expired', 'needs_revision')`),
  executionCheck: check('app_approval_requests_execution_check', sql`${table.executionState} in ('not_started', 'not_applicable', 'scheduled', 'executing', 'completed', 'failed')`),
  basisCheck: check('app_approval_requests_basis_check', sql`${table.approvalBasis} is null or ${table.approvalBasis} in ('votes', 'policy_continuation')`),
  amountCheck: check('app_approval_requests_amount_check', sql`${table.amount} is null or ${table.amount} >= 0`),
  // A request can only be executed (or be executing) after it has been approved.
  executionAfterApproval: check('app_approval_requests_exec_after_approval_check', sql`${table.executionState} in ('not_started', 'not_applicable') or ${table.state} = 'approved'`),
}))

export const approvalDecisions = pgTable('app_approval_decisions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id').notNull(),
  stage: integer('stage').default(0).notNull(),
  // The eligible approver whose vote this is, and the person who actually cast it (a delegate acts under their own identity).
  slotUserId: text('slot_user_id').notNull(),
  actorUserId: text('actor_user_id').notNull(),
  delegationId: uuid('delegation_id'),
  decision: text('decision').notNull(),
  comment: text('comment'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  // One vote per eligible approver per stage: no duplicate or repeated approvals, even by racing requests.
  oneVotePerSlot: unique('app_approval_decisions_slot_unique').on(table.requestId, table.stage, table.slotUserId),
  // And one vote per person: nobody can vote twice by also holding a delegation.
  oneVotePerActor: unique('app_approval_decisions_actor_unique').on(table.requestId, table.stage, table.actorUserId),
  requestIndex: index('app_approval_decisions_request_idx').on(table.workspaceId, table.requestId),
  decisionCheck: check('app_approval_decisions_decision_check', sql`${table.decision} in ('approve', 'reject', 'request_revision')`),
}))

// A delegate may act for someone only after accepting, only within the stated window and scope, and always under their own identity.
export const approvalDelegations = pgTable('app_approval_delegations', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  delegatorUserId: text('delegator_user_id').notNull(),
  delegateUserId: text('delegate_user_id').notNull(),
  // { requestTypes?: string[], maxAmount?: number } ; empty = all request types, any amount
  scope: jsonb('scope').default({}).notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  status: text('status').default('pending_acceptance').notNull(),
  reason: text('reason'),
  respondedAt: timestamp('responded_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  delegatorIndex: index('app_approval_delegations_delegator_idx').on(table.workspaceId, table.delegatorUserId, table.status),
  delegateIndex: index('app_approval_delegations_delegate_idx').on(table.workspaceId, table.delegateUserId, table.status),
  statusCheck: check('app_approval_delegations_status_check', sql`${table.status} in ('pending_acceptance', 'active', 'declined', 'revoked')`),
  windowCheck: check('app_approval_delegations_window_check', sql`${table.endsAt} > ${table.startsAt}`),
  notSelfCheck: check('app_approval_delegations_not_self_check', sql`${table.delegatorUserId} <> ${table.delegateUserId}`),
}))

// A declared period of unavailability. It never reduces the approvals a request needs: it only changes who is reminded and escalated to.
export const approvalAbsences = pgTable('app_approval_absences', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  userId: text('user_id').notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  note: text('note'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  userIndex: index('app_approval_absences_user_idx').on(table.workspaceId, table.userId, table.endsAt),
  windowCheck: check('app_approval_absences_window_check', sql`${table.endsAt} > ${table.startsAt}`),
}))

// ---------------------------------------------------------------------------------------------
// Charity: one-off requests and bounded recurring mandates. Both are decided by the approval engine; paying is a separate step that
// records an outflow in the company ledger (the system never moves real money itself).
export const charityRequests = pgTable('app_charity_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requesterUserId: text('requester_user_id').notNull(),
  recipientName: text('recipient_name').notNull(),
  recipientDetails: text('recipient_details'),
  category: text('category'),
  purpose: text('purpose').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  // The account the donation is paid from. Set by someone with finance rights, not by the requester.
  accountId: uuid('account_id'),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_charity_requests_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_charity_requests_status_check', sql`${table.status} in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')`),
  amountCheck: check('app_charity_requests_amount_check', sql`${table.amount} > 0`),
}))

export const charityMandates = pgTable('app_charity_mandates', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  recipientName: text('recipient_name').notNull(),
  recipientDetails: text('recipient_details'),
  category: text('category'),
  purpose: text('purpose').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  frequency: text('frequency').notNull(),
  startDate: date('start_date').notNull(),
  // A mandate always has a limit: this many payments in total, counting skipped ones. The approval covers amount x totalOccurrences.
  totalOccurrences: integer('total_occurrences').notNull(),
  occurrencesDone: integer('occurrences_done').default(0).notNull(),
  occurrencesSkipped: integer('occurrences_skipped').default(0).notNull(),
  accountId: uuid('account_id'),
  status: text('status').default('pending_approval').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_charity_mandates_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_charity_mandates_status_check', sql`${table.status} in ('pending_approval', 'active', 'paused', 'completed', 'rejected', 'cancelled', 'needs_revision')`),
  frequencyCheck: check('app_charity_mandates_frequency_check', sql`${table.frequency} in ('weekly', 'monthly', 'quarterly', 'yearly')`),
  amountCheck: check('app_charity_mandates_amount_check', sql`${table.amount} > 0`),
  limitCheck: check('app_charity_mandates_limit_check', sql`${table.totalOccurrences} between 1 and 240 and ${table.occurrencesDone} + ${table.occurrencesSkipped} <= ${table.totalOccurrences}`),
}))

export const charityPayments = pgTable('app_charity_payments', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestId: uuid('request_id'),
  mandateId: uuid('mandate_id'),
  dueDate: date('due_date').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  accountId: uuid('account_id'),
  status: text('status').default('blocked').notNull(),
  transactionId: uuid('transaction_id'),
  note: text('note'),
  postedAt: timestamp('posted_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  // One payment per request and one per mandate date, however many times a job, scan or retry runs.
  requestUnique: unique('app_charity_payments_request_unique').on(table.requestId),
  mandateDateUnique: unique('app_charity_payments_mandate_date_unique').on(table.mandateId, table.dueDate),
  workspaceIndex: index('app_charity_payments_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_charity_payments_status_check', sql`${table.status} in ('posted', 'blocked')`),
  sourceCheck: check('app_charity_payments_source_check', sql`(${table.requestId} is null) <> (${table.mandateId} is null)`),
  amountCheck: check('app_charity_payments_amount_check', sql`${table.amount} > 0`),
}))

// A loan's repayment schedule. Restructuring never edits history: unpaid installments are superseded and a new version is created.
export const companyLoanInstallments = pgTable('app_company_loan_installments', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  loanId: uuid('loan_id').notNull(),
  scheduleVersion: integer('schedule_version').default(1).notNull(),
  sequence: integer('sequence').notNull(),
  dueDate: date('due_date').notNull(),
  principalDue: numeric('principal_due', { precision: 14, scale: 2 }).notNull(),
  interestDue: numeric('interest_due', { precision: 14, scale: 2 }).default('0').notNull(),
  totalDue: numeric('total_due', { precision: 14, scale: 2 }).notNull(),
  paidAmount: numeric('paid_amount', { precision: 14, scale: 2 }).default('0').notNull(),
  status: text('status').default('scheduled').notNull(),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  sequenceUnique: unique('app_company_loan_installments_sequence_unique').on(table.loanId, table.scheduleVersion, table.sequence),
  loanIndex: index('app_company_loan_installments_loan_idx').on(table.workspaceId, table.loanId, table.status, table.dueDate),
  statusCheck: check('app_company_loan_installments_status_check', sql`${table.status} in ('scheduled', 'partial', 'paid', 'superseded')`),
  amountCheck: check('app_company_loan_installments_amount_check', sql`${table.totalDue} >= 0 and ${table.paidAmount} >= 0`),
}))

export const companyLoanRestructures = pgTable('app_company_loan_restructures', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  loanId: uuid('loan_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  newTermMonths: integer('new_term_months').notNull(),
  effectiveDate: date('effective_date').notNull(),
  reason: text('reason').notNull(),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  balanceAtRequest: numeric('balance_at_request', { precision: 14, scale: 2 }).notNull(),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  loanIndex: index('app_company_loan_restructures_loan_idx').on(table.workspaceId, table.loanId, table.status),
  statusCheck: check('app_company_loan_restructures_status_check', sql`${table.status} in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')`),
  termCheck: check('app_company_loan_restructures_term_check', sql`${table.newTermMonths} between 1 and 120`),
}))

// ---------------------------------------------------------------------------------------------
// Double-entry ledger. Every journal entry is in ONE currency and balances to the cent (enforced by the database, not only by the
// application). Entries are never edited or deleted: a mistake is corrected by a reversing entry. Currencies are never mixed or converted.
export const ledgerAccounts = pgTable('app_ledger_accounts', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  accountType: text('account_type').notNull(),
  currency: text('currency').notNull(),
  // A bank/cash ledger account mirrors one company finance account.
  financeAccountId: uuid('finance_account_id'),
  status: text('status').default('active').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  codeUnique: unique('app_ledger_accounts_workspace_code_unique').on(table.workspaceId, table.code),
  financeAccountUnique: unique('app_ledger_accounts_finance_account_unique').on(table.financeAccountId),
  typeCheck: check('app_ledger_accounts_type_check', sql`${table.accountType} in ('asset', 'liability', 'equity', 'income', 'expense')`),
  currencyCheck: check('app_ledger_accounts_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const journalEntries = pgTable('app_journal_entries', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  entryNumber: integer('entry_number').notNull(),
  entryDate: date('entry_date').notNull(),
  memo: text('memo').notNull(),
  currency: text('currency').notNull(),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id'),
  reversalOfId: uuid('reversal_of_id'),
  createdByUserId: text('created_by_user_id'),
  idempotencyKey: text('idempotency_key'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  numberUnique: unique('app_journal_entries_workspace_number_unique').on(table.workspaceId, table.entryNumber),
  idempotencyUnique: unique('app_journal_entries_idempotency_unique').on(table.workspaceId, table.idempotencyKey),
  reversalUnique: unique('app_journal_entries_reversal_unique').on(table.reversalOfId),
  sourceIndex: index('app_journal_entries_source_idx').on(table.workspaceId, table.sourceType, table.sourceId),
  currencyCheck: check('app_journal_entries_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const journalLines = pgTable('app_journal_lines', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  entryId: uuid('entry_id').notNull(),
  accountId: uuid('account_id').notNull(),
  debit: numeric('debit', { precision: 16, scale: 2 }).default('0').notNull(),
  credit: numeric('credit', { precision: 16, scale: 2 }).default('0').notNull(),
  // What the money was for: category, cost centre, budget. Used for budget and expense reports.
  dimension: jsonb('dimension').default({}).notNull(),
}, (table) => ({
  entryIndex: index('app_journal_lines_entry_idx').on(table.entryId),
  accountIndex: index('app_journal_lines_account_idx').on(table.workspaceId, table.accountId),
  oneSideCheck: check('app_journal_lines_one_side_check', sql`${table.debit} >= 0 and ${table.credit} >= 0 and ((${table.debit} > 0) <> (${table.credit} > 0))`),
}))

// ---------------------------------------------------------------------------------------------
// Budgets, payment requests, partner distributions and platform support access. All of them are decided by the approval engine; paying
// records an entry in the double-entry ledger. Every amount has its own currency and is never added to another currency.
export const budgets = pgTable('app_budgets', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  // Null = covers every category / cost centre.
  category: text('category'),
  costCentre: text('cost_centre'),
  currency: text('currency').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  limitAmount: numeric('limit_amount', { precision: 16, scale: 2 }).notNull(),
  status: text('status').default('active').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_budgets_workspace_idx').on(table.workspaceId, table.status, table.currency),
  statusCheck: check('app_budgets_status_check', sql`${table.status} in ('active', 'closed')`),
  limitCheck: check('app_budgets_limit_check', sql`${table.limitAmount} > 0`),
  periodCheck: check('app_budgets_period_check', sql`${table.periodEnd} >= ${table.periodStart}`),
  currencyCheck: check('app_budgets_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

export const budgetChanges = pgTable('app_budget_changes', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  budgetId: uuid('budget_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  oldLimit: numeric('old_limit', { precision: 16, scale: 2 }).notNull(),
  newLimit: numeric('new_limit', { precision: 16, scale: 2 }).notNull(),
  reason: text('reason').notNull(),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  budgetIndex: index('app_budget_changes_budget_idx').on(table.workspaceId, table.budgetId, table.status),
  statusCheck: check('app_budget_changes_status_check', sql`${table.status} in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')`),
  limitCheck: check('app_budget_changes_limit_check', sql`${table.newLimit} > 0`),
}))

export const paymentRequests = pgTable('app_payment_requests', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requesterUserId: text('requester_user_id').notNull(),
  payeeName: text('payee_name').notNull(),
  payeeDetails: text('payee_details'),
  category: text('category'),
  costCentre: text('cost_centre'),
  budgetId: uuid('budget_id'),
  amount: numeric('amount', { precision: 16, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  purpose: text('purpose').notNull(),
  // Set when the request would exceed its budget; approvers see this, and the requester had to give a reason.
  overBudget: boolean('over_budget').default(false).notNull(),
  overBudgetReason: text('over_budget_reason'),
  // The account the payment is paid from. Chosen by someone with finance rights, not by the requester.
  accountId: uuid('account_id'),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  transactionId: uuid('transaction_id'),
  journalEntryId: uuid('journal_entry_id'),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_payment_requests_workspace_idx').on(table.workspaceId, table.status, table.currency),
  budgetIndex: index('app_payment_requests_budget_idx').on(table.budgetId, table.status),
  statusCheck: check('app_payment_requests_status_check', sql`${table.status} in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')`),
  amountCheck: check('app_payment_requests_amount_check', sql`${table.amount} > 0`),
  currencyCheck: check('app_payment_requests_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

// What the company is worth, as recorded by its owners at a point in time. A valuation is never edited: a new one is added, so the history stays.
export const entityValuations = pgTable('app_entity_valuations', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  asOf: date('as_of').notNull(),
  method: text('method').default('owner_estimate').notNull(),
  note: text('note'),
  recordedByUserId: text('recorded_by_user_id').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  workspaceIndex: index('app_entity_valuations_workspace_idx').on(table.workspaceId, table.asOf),
  amountCheck: check('app_entity_valuations_amount_check', sql`${table.amount} >= 0`),
  currencyCheck: check('app_entity_valuations_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
  methodCheck: check('app_entity_valuations_method_check', sql`${table.method} in ('owner_estimate', 'independent_appraisal', 'investment_round', 'formula', 'book_value')`),
}))

export const distributions = pgTable('app_distributions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requesterUserId: text('requester_user_id').notNull(),
  currency: text('currency').notNull(),
  totalAmount: numeric('total_amount', { precision: 16, scale: 2 }).notNull(),
  reason: text('reason').notNull(),
  accountId: uuid('account_id'),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  journalEntryId: uuid('journal_entry_id'),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_distributions_workspace_idx').on(table.workspaceId, table.status, table.currency),
  statusCheck: check('app_distributions_status_check', sql`${table.status} in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')`),
  amountCheck: check('app_distributions_amount_check', sql`${table.totalAmount} > 0`),
  currencyCheck: check('app_distributions_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

// Each partner's share, frozen when the distribution was proposed (profit-share percentages can change later without altering it).
export const distributionLines = pgTable('app_distribution_lines', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  distributionId: uuid('distribution_id').notNull(),
  partnerUserId: text('partner_user_id').notNull(),
  profitSharePercent: numeric('profit_share_percent', { precision: 7, scale: 4 }).notNull(),
  amount: numeric('amount', { precision: 16, scale: 2 }).notNull(),
  status: text('status').default('pending').notNull(),
  transactionId: uuid('transaction_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
}, (table) => ({
  partnerUnique: unique('app_distribution_lines_partner_unique').on(table.distributionId, table.partnerUserId),
  statusCheck: check('app_distribution_lines_status_check', sql`${table.status} in ('pending', 'paid')`),
  amountCheck: check('app_distribution_lines_amount_check', sql`${table.amount} >= 0`),
}))

// Platform support can only see a company's diagnostics after the company approves, for a limited time, and every use is logged
// in the company's own audit trail. There is no permanent or hidden access.
export const supportAccessGrants = pgTable('app_support_access_grants', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  supportUserId: text('support_user_id').notNull(),
  reason: text('reason').notNull(),
  requestedHours: integer('requested_hours').notNull(),
  status: text('status').default('requested').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  activatedAt: timestamp('activated_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedByUserId: text('revoked_by_user_id'),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_support_access_grants_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_support_access_grants_status_check', sql`${table.status} in ('requested', 'active', 'rejected', 'revoked', 'expired', 'cancelled')`),
  hoursCheck: check('app_support_access_grants_hours_check', sql`${table.requestedHours} between 1 and 24`),
}))

// Platform-level record of refused requests by people who are NOT members of the company they aimed at. Never shown inside a company.
export const securityEvents = pgTable('app_security_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: text('user_id').notNull(),
  workspaceAttempted: text('workspace_attempted'),
  eventType: text('event_type').notNull(),
  method: text('method').notNull(),
  route: text('route').notNull(),
  status: integer('status').notNull(),
  ip: text('ip'),
  createdAt: timestamps.createdAt,
}, (table) => ({
  userIndex: index('app_security_events_user_idx').on(table.userId, table.createdAt),
  workspaceIndex: index('app_security_events_workspace_idx').on(table.workspaceAttempted, table.createdAt),
}))

// Switches and numbers for automations, editable at runtime. A missing row means "use the built-in default". The all-zero workspace id holds platform-wide settings.
export const automationSettings = pgTable('app_automation_settings', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  key: text('key').notNull(),
  enabled: boolean('enabled').default(true).notNull(),
  params: jsonb('params').default({}).notNull(),
  updatedByUserId: text('updated_by_user_id'),
  ...timestamps,
}, (table) => ({
  keyUnique: unique('app_automation_settings_workspace_key_unique').on(table.workspaceId, table.key),
}))

// A proposed manual journal entry. Nothing is posted to the ledger until the approval engine approves it.
export const manualJournalProposals = pgTable('app_manual_journal_proposals', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requesterUserId: text('requester_user_id').notNull(),
  entryDate: date('entry_date').notNull(),
  memo: text('memo').notNull(),
  reason: text('reason').notNull(),
  currency: text('currency').notNull(),
  totalAmount: numeric('total_amount', { precision: 16, scale: 2 }).notNull(),
  lines: jsonb('lines').notNull(),
  status: text('status').default('pending').notNull(),
  approvalRequestId: uuid('approval_request_id'),
  journalEntryId: uuid('journal_entry_id'),
  appliedAt: timestamp('applied_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_manual_journal_proposals_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_manual_journal_proposals_status_check', sql`${table.status} in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')`),
  amountCheck: check('app_manual_journal_proposals_amount_check', sql`${table.totalAmount} > 0`),
}))

export const contractors = pgTable('app_contractors', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  name: text('name').notNull(),
  discipline: text('discipline').default('').notNull(),
  activeProject: text('active_project'),
  email: text('email'),
  phone: text('phone'),
  hourlyRate: numeric('hourly_rate', { precision: 14, scale: 2 }).default('0').notNull(),
  currency: text('currency').default('USD').notNull(),
  taxFormStatus: text('tax_form_status').default('missing').notNull(),
  taxFormExpiresOn: date('tax_form_expires_on'),
  status: text('status').default('active').notNull(),
  notes: text('notes'),
  createdByUserId: text('created_by_user_id').notNull(),
  updatedByUserId: text('updated_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  idWorkspaceUnique: unique('app_contractors_id_workspace_unique').on(table.id, table.workspaceId),
  workspaceIndex: index('app_contractors_workspace_idx').on(table.workspaceId, table.status),
  nameCheck: check('app_contractors_name_check', sql`length(trim(${table.name})) between 1 and 160`),
  rateCheck: check('app_contractors_rate_check', sql`${table.hourlyRate} >= 0`),
  taxFormCheck: check('app_contractors_tax_form_check', sql`${table.taxFormStatus} in ('missing', 'received', 'expired')`),
  statusCheck: check('app_contractors_status_check', sql`${table.status} in ('active', 'ended')`),
}))

export const contractorInvoices = pgTable('app_contractor_invoices', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  contractorId: uuid('contractor_id').notNull(),
  projectId: uuid('project_id'),
  invoiceNumber: text('invoice_number'),
  description: text('description').default('').notNull(),
  hours: numeric('hours', { precision: 10, scale: 2 }).default('0').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  invoiceDate: date('invoice_date').notNull(),
  status: text('status').default('submitted').notNull(),
  approvedByUserId: text('approved_by_user_id'),
  paidAt: timestamp('paid_at', { withTimezone: true }),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  contractorForeignKey: foreignKey({
    name: 'app_contractor_invoices_workspace_contractor_fk',
    columns: [table.contractorId, table.workspaceId],
    foreignColumns: [contractors.id, contractors.workspaceId],
  }).onDelete('cascade'),
  workspaceIndex: index('app_contractor_invoices_workspace_idx').on(table.workspaceId, table.status, table.invoiceDate),
  contractorIndex: index('app_contractor_invoices_contractor_idx').on(table.contractorId, table.invoiceDate),
  amountCheck: check('app_contractor_invoices_amount_check', sql`${table.amount} > 0`),
  hoursCheck: check('app_contractor_invoices_hours_check', sql`${table.hours} >= 0`),
  statusCheck: check('app_contractor_invoices_status_check', sql`${table.status} in ('submitted', 'approved', 'paid', 'rejected')`),
}))

export const bids = pgTable('app_bids', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  bidNumber: integer('bid_number').notNull(),
  title: text('title').notNull(),
  divisionScope: text('division_scope'),
  clientName: text('client_name').notNull(),
  amount: numeric('amount', { precision: 14, scale: 2 }).notNull(),
  currency: text('currency').default('USD').notNull(),
  dueDate: date('due_date'),
  status: text('status').default('active').notNull(),
  winPercent: integer('win_percent').default(50).notNull(),
  takeoffProgress: integer('takeoff_progress').default(0).notNull(),
  rfiBlocker: text('rfi_blocker'),
  specValidated: boolean('spec_validated').default(false).notNull(),
  estimator: text('estimator'),
  notes: text('notes'),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  numberUnique: unique('app_bids_workspace_number_unique').on(table.workspaceId, table.bidNumber),
  idWorkspaceUnique: unique('app_bids_id_workspace_unique').on(table.id, table.workspaceId),
  workspaceIndex: index('app_bids_workspace_idx').on(table.workspaceId, table.status),
  titleCheck: check('app_bids_title_check', sql`length(trim(${table.title})) between 1 and 200`),
  amountCheck: check('app_bids_amount_check', sql`${table.amount} >= 0`),
  statusCheck: check('app_bids_status_check', sql`${table.status} in ('active', 'submitted', 'under_review', 'awarded', 'lost')`),
  winCheck: check('app_bids_win_check', sql`${table.winPercent} between 0 and 100`),
  takeoffCheck: check('app_bids_takeoff_check', sql`${table.takeoffProgress} between 0 and 100`),
}))

export const bidRfis = pgTable('app_bid_rfis', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  rfiNumber: integer('rfi_number').notNull(),
  title: text('title').notNull(),
  description: text('description').default('').notNull(),
  clientName: text('client_name').notNull(),
  projectName: text('project_name').notNull(),
  assignedTo: text('assigned_to'),
  priority: text('priority').default('medium').notNull(),
  status: text('status').default('awaiting_response').notNull(),
  csiDivision: text('csi_division'),
  deltaCost: numeric('delta_cost', { precision: 14, scale: 2 }).default('0').notNull(),
  deltaTonnage: numeric('delta_tonnage', { precision: 12, scale: 2 }).default('0').notNull(),
  dueDate: date('due_date'),
  linkedBidId: uuid('linked_bid_id'),
  resolvedNote: text('resolved_note'),
  resolvedAt: timestamp('resolved_at', { withTimezone: true }),
  deltaAppliedAt: timestamp('delta_applied_at', { withTimezone: true }),
  createdByUserId: text('created_by_user_id').notNull(),
  ...timestamps,
}, (table) => ({
  numberUnique: unique('app_bid_rfis_workspace_number_unique').on(table.workspaceId, table.rfiNumber),
  bidForeignKey: foreignKey({
    name: 'app_bid_rfis_linked_bid_fk',
    columns: [table.linkedBidId],
    foreignColumns: [bids.id],
  }).onDelete('set null'),
  workspaceIndex: index('app_bid_rfis_workspace_idx').on(table.workspaceId, table.status),
  titleCheck: check('app_bid_rfis_title_check', sql`length(trim(${table.title})) between 1 and 200`),
  priorityCheck: check('app_bid_rfis_priority_check', sql`${table.priority} in ('critical', 'high', 'medium', 'low')`),
  statusCheck: check('app_bid_rfis_status_check', sql`${table.status} in ('awaiting_response', 'draft_ready', 'under_review', 'resolved')`),
}))

export const appSchema = {
  users,
  userCredentials,
  userSessions,
  passwordResetTokens,
  workspaces,
  memberships,
  entityOwnerships,
  entityInvitations,
  workspaceInvitations,
  clients,
  employees,
  employeeCompensation,
  hrPayrollRuns,
  hrPayrollItems,
  projects,
  projectAccess,
  projectTasks,
  projectDeliverables,
  deliverableVersions,
  projectMessages,
  projectRfis,
  notificationPreferences,
  bankLinks,
  connectedAccounts,
  oauthStates,
  mobileDevices,
  mobileSessions,
  reserveFunds,
  reserveDrawdowns,
  contracts,
  groups,
  groupMembers,
  groupCompanies,
  reminders,
  reminderTargets,
  chats,
  chatMembers,
  chatMessages,
  messagePolicies,
  securityAlerts,
  notifications,
  salesLeads,
  salesActivities,
  salesQuotes,
  salesQuoteItems,
  attendanceRecords,
  hrAttendance,
  hrLeaveRequests,
  hrLeavePolicies,
  expenseReceipts,
  hrAdvances,
  hrPayrollDeductions,
  hrOffboardings,
  serviceCategories,
  services,
  projectTemplates,
  paymentConnections,
  paymentMovements,
  auditLogs,
  financeAccounts,
  financeTransactions,
  financeExpenses,
  financeInvoices,
  financePayments,
  invoicePaymentLinks,
  personalWealthEvents,
  financeReconciliations,
  financeTasks,
  ownershipHistory,
  ownershipChangeRequests,
  legalDocuments,
  legalDocumentVersions,
  agreements,
  agreementParties,
  agreementApprovals,
  agreementSignatures,
  legalDocumentAuditLogs,
  personalAccounts,
  personalTransactions,
  personalAssets,
  personalLiabilities,
  companyLoans,
  companyLoanPayments,
  companyLoanEligibilityPolicies,
  companyLoanApplications,
  personalDebtPayments,
  personalMoneyRelationships,
  personalSettlements,
  personalSettlementAllocations,
  personalProperties,
  departments,
  roles,
  permissions,
  rolePermissions,
  userRoles,
  salesLeadOwnershipEvents,
  jobs,
  schedulerRuns,
  securityEvents,
  automationSettings,
  manualJournalProposals,
  budgets,
  budgetChanges,
  paymentRequests,
  distributions,
  entityValuations,
  distributionLines,
  supportAccessGrants,
  ledgerAccounts,
  journalEntries,
  journalLines,
  companyLoanInstallments,
  companyLoanRestructures,
  charityRequests,
  charityMandates,
  charityPayments,
  approvalPolicies,
  approvalRequests,
  approvalDecisions,
  approvalDelegations,
  approvalAbsences,
  qaTemplates,
  deliverableReviews,
  deliverableDefects,
  deliveries,
  deliveryEvents,
  projectSettings,
  projectEvents,
  timeEntries,
  commissionPolicies,
  clientAcquisitions,
  commissions,
  commissionEvents,
  telephonyConnections,
  telephonyCalls,
  telephonyWebhookEvents,
  telephonyDoNotCall,
}
// ---------------------------------------------------------------------------------------------
// Monthly statements: a frozen record of one calendar month of a company's books, emailed to the owners for safekeeping. The figures are
// stored exactly as they were sent, with a hash of them, so a copy kept in someone's mailbox can always be matched against the portal.
export const monthlyStatements = pgTable('app_monthly_statements', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  // The calendar month this covers, as YYYY-MM.
  period: text('period').notNull(),
  figures: jsonb('figures').notNull(),
  figuresHash: text('figures_hash').notNull(),
  // scheduled = made by the monthly run; manual = someone asked for it.
  origin: text('origin').default('scheduled').notNull(),
  generatedByUserId: text('generated_by_user_id'),
  // One entry per address the statement was sent to: { status: queued | sent | failed, at, error }.
  deliveries: jsonb('deliveries').default({}).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  periodUnique: unique('app_monthly_statements_workspace_period_unique').on(table.workspaceId, table.period),
  periodCheck: check('app_monthly_statements_period_check', sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  originCheck: check('app_monthly_statements_origin_check', sql`${table.origin} in ('scheduled', 'manual')`),
}))

export const statementSettings = pgTable('app_statement_settings', {
  workspaceId: uuid('workspace_id').primaryKey(),
  enabled: boolean('enabled').default(true).notNull(),
  // Day of the month (1-28) on or after which last month's statement is sent.
  sendDay: integer('send_day').default(1).notNull(),
  // Extra addresses (an accountant, a personal backup mailbox) besides the company owners.
  extraRecipients: jsonb('extra_recipients').default([]).notNull(),
  // Optional password for the PDF, kept encrypted. When set, the plain CSV is not attached.
  pdfPasswordEnc: text('pdf_password_enc'),
  updatedByUserId: text('updated_by_user_id'),
  ...timestamps,
}, (table) => ({
  dayCheck: check('app_statement_settings_day_check', sql`${table.sendDay} between 1 and 28`),
}))

// Personal monthly statements: the same frozen, emailed record as a company's, for one person's own money. Never visible to any company.
export const personalStatements = pgTable('app_personal_statements', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id').notNull(),
  period: text('period').notNull(),
  figures: jsonb('figures').notNull(),
  figuresHash: text('figures_hash').notNull(),
  origin: text('origin').default('scheduled').notNull(),
  deliveries: jsonb('deliveries').default({}).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  periodUnique: unique('app_personal_statements_user_period_unique').on(table.userId, table.period),
  periodCheck: check('app_personal_statements_period_check', sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
  originCheck: check('app_personal_statements_origin_check', sql`${table.origin} in ('scheduled', 'manual')`),
}))

export const personalStatementSettings = pgTable('app_personal_statement_settings', {
  userId: uuid('user_id').primaryKey(),
  enabled: boolean('enabled').default(true).notNull(),
  sendDay: integer('send_day').default(1).notNull(),
  extraRecipients: jsonb('extra_recipients').default([]).notNull(),
  pdfPasswordEnc: text('pdf_password_enc'),
  ...timestamps,
}, (table) => ({
  dayCheck: check('app_personal_statement_settings_day_check', sql`${table.sendDay} between 1 and 28`),
}))

// Notices the platform sends to companies (planned maintenance, a new feature). The notice and how far it reached are kept; each person receives
// it as an ordinary notification in their company (and optionally by email).
export const platformAnnouncements = pgTable('app_platform_announcements', {
  id: uuid('id').defaultRandom().primaryKey(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  // all = every active company; company = one company.
  scope: text('scope').notNull(),
  workspaceId: uuid('workspace_id'),
  // owners = owners and admins; staff = every employee (never clients).
  audience: text('audience').notNull(),
  sendEmail: boolean('send_email').default(false).notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  companyCount: integer('company_count').default(0).notNull(),
  recipientCount: integer('recipient_count').default(0).notNull(),
  emailCount: integer('email_count').default(0).notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  createdIndex: index('app_platform_announcements_created_idx').on(table.createdAt),
  scopeCheck: check('app_platform_announcements_scope_check', sql`${table.scope} in ('all', 'company')`),
  audienceCheck: check('app_platform_announcements_audience_check', sql`${table.audience} in ('owners', 'staff')`),
}))

// What Refay Management bills each company for its plan. One invoice per company per period; paid or voided, never edited. This is the platform's
// own bookkeeping: it records what is owed and what was received, it does not charge a card.
export const platformInvoices = pgTable('app_platform_invoices', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  subscriptionId: uuid('subscription_id'),
  invoiceNumber: text('invoice_number').notNull(),
  planName: text('plan_name').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  // open = waiting for payment; paid; void = cancelled (kept, never deleted).
  status: text('status').default('open').notNull(),
  issuedOn: date('issued_on').notNull(),
  dueOn: date('due_on').notNull(),
  paidOn: date('paid_on'),
  paymentMethod: text('payment_method'),
  paymentReference: text('payment_reference'),
  voidReason: text('void_reason'),
  lastSentAt: timestamp('last_sent_at', { withTimezone: true }),
  createdByUserId: text('created_by_user_id'),
  ...timestamps,
}, (table) => ({
  numberUnique: unique('app_platform_invoices_number_unique').on(table.invoiceNumber),
  // A cancelled invoice frees its period, so it can be invoiced again.
  periodUnique: uniqueIndex('app_platform_invoices_period_unique').on(table.workspaceId, table.periodStart).where(sql`${table.status} <> 'void'`),
  workspaceIndex: index('app_platform_invoices_workspace_idx').on(table.workspaceId, table.status),
  statusCheck: check('app_platform_invoices_status_check', sql`${table.status} in ('open', 'paid', 'void')`),
  amountCheck: check('app_platform_invoices_amount_check', sql`${table.amount} >= 0`),
  periodCheck: check('app_platform_invoices_period_check', sql`${table.periodEnd} >= ${table.periodStart}`),
  currencyCheck: check('app_platform_invoices_currency_check', sql`${table.currency} ~ '^[A-Z]{3}$'`),
}))

// One row per backup attempt: when, whether it worked, what files it made and whether the copy was checked. The backups themselves live in BACKUP_DIR,
// never in the database. Status and sizes only; nothing from inside a company.
export const backupRuns = pgTable('app_backup_runs', {
  id: uuid('id').defaultRandom().primaryKey(),
  startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  // scheduled = the daily run; manual = an administrator asked for one.
  trigger: text('trigger').default('scheduled').notNull(),
  triggeredByUserId: text('triggered_by_user_id'),
  status: text('status').default('running').notNull(),
  // The folder name inside BACKUP_DIR and the files in it: [{ name, kind: database | files | uploads, bytes }].
  folder: text('folder'),
  artifacts: jsonb('artifacts').default([]).notNull(),
  encrypted: boolean('encrypted').default(false).notNull(),
  // The database copy was read back and its table list checked.
  verified: boolean('verified').default(false).notNull(),
  // none | ok | failed: the optional command that copies the backup somewhere else.
  copyStatus: text('copy_status').default('none').notNull(),
  error: text('error'),
  purgedAt: timestamp('purged_at', { withTimezone: true }),
}, (table) => ({
  startedIndex: index('app_backup_runs_started_idx').on(table.startedAt),
  // Only one backup can be running at a time, however many tried to start together.
  oneRunning: uniqueIndex('app_backup_runs_one_running_idx').on(table.status).where(sql`${table.status} = 'running'`),
  statusCheck: check('app_backup_runs_status_check', sql`${table.status} in ('running', 'succeeded', 'failed')`),
  triggerCheck: check('app_backup_runs_trigger_check', sql`${table.trigger} in ('scheduled', 'manual')`),
  copyCheck: check('app_backup_runs_copy_check', sql`${table.copyStatus} in ('none', 'ok', 'failed')`),
}))

// Help requests from a company to Refay Management, and the conversation about each. A request is written by the company on purpose; nothing else from
// inside the company is attached to it. open = waiting for the platform; answered = the platform replied; closed.
export const supportTickets = pgTable('app_support_tickets', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  createdByUserId: text('created_by_user_id').notNull(),
  subject: text('subject').notNull(),
  category: text('category').default('question').notNull(),
  status: text('status').default('open').notNull(),
  lastMessageAt: timestamp('last_message_at', { withTimezone: true }).defaultNow().notNull(),
  // Someone on the other side has written since this side last looked.
  companyUnread: boolean('company_unread').default(false).notNull(),
  platformUnread: boolean('platform_unread').default(true).notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => ({
  workspaceIndex: index('app_support_tickets_workspace_idx').on(table.workspaceId, table.status),
  statusIndex: index('app_support_tickets_status_idx').on(table.status, table.lastMessageAt),
  statusCheck: check('app_support_tickets_status_check', sql`${table.status} in ('open', 'answered', 'closed')`),
  categoryCheck: check('app_support_tickets_category_check', sql`${table.category} in ('question', 'problem', 'billing', 'other')`),
}))

export const supportMessages = pgTable('app_support_messages', {
  id: uuid('id').defaultRandom().primaryKey(),
  ticketId: uuid('ticket_id').notNull(),
  workspaceId: uuid('workspace_id').notNull(),
  authorUserId: text('author_user_id').notNull(),
  // company = a person in the company; platform = Refay Management staff.
  authorKind: text('author_kind').notNull(),
  body: text('body').notNull(),
  createdAt: timestamps.createdAt,
}, (table) => ({
  ticketIndex: index('app_support_messages_ticket_idx').on(table.ticketId, table.createdAt),
  kindCheck: check('app_support_messages_kind_check', sql`${table.authorKind} in ('company', 'platform')`),
}))

// A company's own request for a copy of everything it has stored. The file is made in the background, kept for a few days for the owner to download, then removed.
export const companyExports = pgTable('app_company_exports', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  // working = being made; ready = can be downloaded; failed; expired = removed after its keep time.
  status: text('status').default('working').notNull(),
  fileName: text('file_name'),
  // Size in bytes (a number that can exceed two gigabytes, so it is read back as text).
  bytes: numeric('bytes', { precision: 16, scale: 0 }),
  sha256: text('sha256'),
  // How many rows of each kind and how many files went in, and what was left out and why.
  summary: jsonb('summary').default({}).notNull(),
  error: text('error'),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  downloadedAt: timestamp('downloaded_at', { withTimezone: true }),
  createdAt: timestamps.createdAt,
}, (table) => ({
  workspaceIndex: index('app_company_exports_workspace_idx').on(table.workspaceId, table.createdAt),
  oneWorking: uniqueIndex('app_company_exports_one_working_idx').on(table.workspaceId).where(sql`${table.status} = 'working'`),
  statusCheck: check('app_company_exports_status_check', sql`${table.status} in ('working', 'ready', 'failed', 'expired')`),
}))

// A company owner's request to have the company and all its data erased. It waits out a cooling-off period (the company keeps working and the owner can
// cancel), the platform can put it on hold, and when it runs the company's data is removed. This row stays afterwards as the platform's record of it:
// who asked, when, and how much was removed. It holds no company data beyond the company's name.
export const companyDeletions = pgTable('app_company_deletions', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  companyName: text('company_name').notNull(),
  requestedByUserId: text('requested_by_user_id').notNull(),
  requestedAt: timestamp('requested_at', { withTimezone: true }).defaultNow().notNull(),
  scheduledFor: timestamp('scheduled_for', { withTimezone: true }).notNull(),
  // pending = counting down; cancelled; executed = the data is gone; failed = it ran and stopped part-way (see error).
  status: text('status').default('pending').notNull(),
  reason: text('reason'),
  onHold: boolean('on_hold').default(false).notNull(),
  holdReason: text('hold_reason'),
  holdByUserId: text('hold_by_user_id'),
  reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledByUserId: text('cancelled_by_user_id'),
  executedAt: timestamp('executed_at', { withTimezone: true }),
  summary: jsonb('summary').default({}).notNull(),
  error: text('error'),
}, (table) => ({
  workspaceIndex: index('app_company_deletions_workspace_idx').on(table.workspaceId, table.status),
  onePending: uniqueIndex('app_company_deletions_one_pending_idx').on(table.workspaceId).where(sql`${table.status} = 'pending'`),
  statusCheck: check('app_company_deletions_status_check', sql`${table.status} in ('pending', 'cancelled', 'executed', 'failed')`),
}))

