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
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
}, (table) => ({
  emailUnique: unique('app_users_email_unique').on(table.email),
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
  country: text('country'),
  taxId: text('tax_id'),
  currency: text('currency').default('USD').notNull(),
  createdByUserId: text('created_by_user_id'),
  status: text('status').default('active').notNull(),
  ...timestamps,
}, (table) => ({
  slugUnique: unique('app_workspaces_slug_unique').on(table.slug),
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
  createdAt: timestamps.createdAt,
}, (table) => ({
  tokenUnique: unique('app_entity_invitations_token_unique').on(table.tokenHash),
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
  hrleaverequeststypecheckCheck: check('app_hr_leave_requests_type_check', sql`${table.leaveType} IN ('annual', 'sick', 'unpaid', 'other')`),
  leaverequestsstatuscheckCheck: check('app_hr_leave_requests_status_check', sql`${table.status} IN ('pending', 'approved', 'declined', 'cancelled')`),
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
})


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
  ...timestamps,
})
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
  createdAt: timestamps.createdAt,
  updatedAt: timestamps.updatedAt,
})

export const legalDocuments = pgTable('app_legal_documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id').notNull(),
  title: text('title').notNull(),
  documentType: text('document_type').notNull(),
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
  ...timestamps,
})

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
  remindClients: boolean('remind_clients').default(false).notNull(),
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
  auditLogs,
  financeAccounts,
  financeTransactions,
  financeExpenses,
  financeInvoices,
  financePayments,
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