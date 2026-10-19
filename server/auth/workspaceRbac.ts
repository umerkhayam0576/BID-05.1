import { and, eq } from 'drizzle-orm'
import { departments, permissions, rolePermissions, roles, userRoles } from '../db/app-schema'

const defaultPermissionCatalog = [
  { code: 'dashboard.view', name: 'View Dashboard', module: 'Dashboard', description: 'View the workspace dashboard and summary cards.' },
  { code: 'people.manage', name: 'Manage People', module: 'People', description: 'Manage users, roles, and access for the workspace.' },
  { code: 'people.view', name: 'View People', module: 'People', description: 'View employee and workspace user records.' },
  { code: 'clients.manage', name: 'Manage Clients', module: 'Clients', description: 'Create, edit, and manage client records.' },
  { code: 'clients.view', name: 'View Clients', module: 'Clients', description: 'View client records and profile information.' },
  { code: 'projects.view', name: 'View Projects', module: 'Projects', description: 'View project records and statuses.' },
  { code: 'projects.manage', name: 'Manage Projects', module: 'Projects', description: 'Create and manage project records and workflows.' },
  { code: 'services.view', name: 'View Services', module: 'Services', description: 'View the service catalog and delivery information.' },
  { code: 'services.manage', name: 'Manage Services', module: 'Services', description: 'Configure the service catalog and service operations.' },
  { code: 'finance.view', name: 'View Finance', module: 'Finance', description: 'View finance information and account summaries.' },
  { code: 'finance.manage', name: 'Manage Finance', module: 'Finance', description: 'Create and maintain finance records and settings.' },
  { code: 'expenses.view', name: 'View Expenses', module: 'Expenses', description: 'View expense records and approvals.' },
  { code: 'expenses.manage', name: 'Manage Expenses', module: 'Expenses', description: 'Create and update expense records.' },
  { code: 'payouts.view', name: 'View Payouts', module: 'Payouts', description: 'View payout records and status.' },
  { code: 'payouts.manage', name: 'Manage Payouts', module: 'Payouts', description: 'Create and approve payouts.' },
  { code: 'payroll.view', name: 'View Payroll', module: 'Payroll', description: 'View payroll information and pay history.' },
  { code: 'payroll.manage', name: 'Manage Payroll', module: 'Payroll', description: 'Manage payroll entries and compensation records.' },
  { code: 'hr.employees.view', name: 'View HR Employee Records', module: 'HR', description: 'View non-sensitive employee profiles and employment records.' },
  { code: 'hr.employees.manage', name: 'Manage HR Employee Records', module: 'HR', description: 'Create and update employee profiles and employment records.' },
  { code: 'hr.salary.view', name: 'View Compensation', module: 'HR', description: 'View employee compensation and salary history.' },
  { code: 'hr.salary.manage', name: 'Manage Compensation', module: 'HR', description: 'Create and update employee compensation records.' },
  { code: 'hr.payroll.view', name: 'View HR Payroll', module: 'HR', description: 'View HR payroll runs and payroll records.' },
  { code: 'hr.payroll.manage', name: 'Manage HR Payroll', module: 'HR', description: 'Prepare and manage HR payroll runs.' },
  { code: 'hr.attendance.view', name: 'View HR Attendance', module: 'HR', description: 'View employee attendance and time records.' },
  { code: 'hr.attendance.manage', name: 'Manage HR Attendance', module: 'HR', description: 'Manage attendance records, schedules, and corrections.' },
  { code: 'hr.attendance.self_view', name: 'View Own Attendance', module: 'HR', description: 'View the signed-in employee’s own attendance records.' },
  { code: 'hr.attendance.self_manage', name: 'Record Own Attendance', module: 'HR', description: 'Clock in and out for the signed-in employee.' },
  { code: 'hr.leave.view', name: 'View HR Leave', module: 'HR', description: 'View leave requests and balances.' },
  { code: 'hr.leave.manage', name: 'Manage HR Leave', module: 'HR', description: 'Manage leave policies, balances, and approvals.' },
  { code: 'hr.leave.self_view', name: 'View Own Leave', module: 'HR', description: 'View the signed-in employee’s own leave requests.' },
  { code: 'hr.leave.self_manage', name: 'Request Own Leave', module: 'HR', description: 'Submit leave requests for the signed-in employee.' },
  { code: 'hr.bank_details.view', name: 'View Employee Bank Details', module: 'HR', description: 'View protected employee payment details.' },
  { code: 'hr.bank_details.manage', name: 'Manage Employee Bank Details', module: 'HR', description: 'Create and update protected employee payment details.' },
  { code: 'employees.manage', name: 'Manage Employees', module: 'People', description: 'Manage employee records and assignments.' },
  { code: 'employees.view', name: 'View Employees', module: 'People', description: 'View employee profiles and assignments.' },
  { code: 'reports.view', name: 'View Reports', module: 'Reports', description: 'Access reports and analytics tiles.' },
  { code: 'sales.manage', name: 'Manage Sales', module: 'Sales', description: 'Manage sales opportunities and pipeline activity.' },
  { code: 'sales.view', name: 'View Sales', module: 'Sales', description: 'View sales pipeline and activity.' },
  { code: 'sales.quotes.approve', name: 'Approve Sales Quotations', module: 'Sales', description: 'Approve quotations before they can be sent to a client.' },
  { code: 'sales.calls.view_all', name: 'View All Sales Calls', module: 'Sales', description: 'View every salesperson call history and call recordings.' },
  { code: 'sales.leads.assign', name: 'Assign and Merge Sales Leads', module: 'Sales', description: 'Reassign lead ownership and merge duplicate leads.' },
  { code: 'commissions.view', name: 'View All Commissions', module: 'Commissions', description: 'View every commission and the commission policies. Everyone can always see their own.' },
  { code: 'commissions.manage', name: 'Manage Commission Policies', module: 'Commissions', description: 'Create commission policies, resolve client attribution, reverse or dispute commissions.' },
  { code: 'commissions.approve', name: 'Approve Commissions', module: 'Commissions', description: 'Approve estimated commissions and mark them payable.' },
  { code: 'commissions.pay', name: 'Pay Commissions', module: 'Commissions', description: 'Record that an approved commission was paid out.' },
  { code: 'projects.override', name: 'Configure and Override Project Start Rules', module: 'Projects', description: 'Set the project start rule and working calendar, and approve a project start that does not meet the rule.' },
  { code: 'approvals.request', name: 'Submit Approval Requests', module: 'Governance', description: 'Submit requests (payments, donations, loans...) for approval under the company policies.' },
  { code: 'governance.manage', name: 'Manage Governance Policies', module: 'Governance', description: 'Create approval policies and change how the company makes decisions. Does not by itself allow approving anything.' },
  { code: 'integrations.manage', name: 'Manage Integrations', module: 'Access Control', description: 'Connect, configure and disable external providers such as telephony.' },
  { code: 'roles.manage', name: 'Manage Roles', module: 'Access Control', description: 'Create and update workspace roles and permissions.' },
  { code: 'portal.preview', name: 'Preview Portal', module: 'Access Control', description: 'Preview a role-based portal without granting real access.' },
  { code: 'security.audit', name: 'Audit Security', module: 'Access Control', description: 'Review access and authorization changes for the workspace.' },
] as const

export const DEFAULT_ROLE_PERMISSION_CODES: Record<string, string[]> = {
  OWNER: ['dashboard.view', 'people.manage', 'people.view', 'clients.manage', 'clients.view', 'projects.view', 'projects.manage', 'services.view', 'services.manage', 'finance.view', 'finance.manage', 'expenses.view', 'expenses.manage', 'payouts.view', 'payouts.manage', 'payroll.view', 'payroll.manage', 'hr.employees.view', 'hr.employees.manage', 'hr.salary.view', 'hr.salary.manage', 'hr.payroll.view', 'hr.payroll.manage', 'hr.attendance.view', 'hr.attendance.manage', 'hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.view', 'hr.leave.manage', 'hr.leave.self_view', 'hr.leave.self_manage', 'hr.bank_details.view', 'hr.bank_details.manage', 'employees.manage', 'employees.view', 'reports.view', 'sales.manage', 'sales.view', 'sales.quotes.approve', 'sales.calls.view_all', 'sales.leads.assign', 'projects.override', 'commissions.view', 'commissions.manage', 'commissions.approve', 'commissions.pay', 'integrations.manage', 'roles.manage', 'portal.preview', 'security.audit', 'approvals.request', 'governance.manage'],
  ADMIN: ['dashboard.view', 'people.manage', 'people.view', 'clients.manage', 'clients.view', 'projects.view', 'projects.manage', 'services.view', 'services.manage', 'finance.view', 'finance.manage', 'expenses.view', 'expenses.manage', 'payouts.manage', 'payouts.view', 'payroll.view', 'payroll.manage', 'hr.employees.view', 'hr.employees.manage', 'hr.salary.view', 'hr.salary.manage', 'hr.payroll.view', 'hr.payroll.manage', 'hr.attendance.view', 'hr.attendance.manage', 'hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.view', 'hr.leave.manage', 'hr.leave.self_view', 'hr.leave.self_manage', 'hr.bank_details.view', 'hr.bank_details.manage', 'employees.manage', 'employees.view', 'reports.view', 'sales.manage', 'sales.view', 'sales.quotes.approve', 'sales.calls.view_all', 'sales.leads.assign', 'projects.override', 'commissions.view', 'commissions.manage', 'commissions.approve', 'commissions.pay', 'integrations.manage', 'roles.manage', 'portal.preview', 'security.audit', 'approvals.request', 'governance.manage'],
  SALES: ['clients.manage', 'clients.view', 'dashboard.view', 'projects.view', 'reports.view', 'sales.manage', 'sales.view', 'approvals.request'],
  EMPLOYEE: ['dashboard.view', 'expenses.view', 'projects.view', 'services.view', 'hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.self_view', 'hr.leave.self_manage', 'approvals.request'],
  FINANCE: ['dashboard.view', 'expenses.manage', 'expenses.view', 'finance.manage', 'finance.view', 'payouts.manage', 'payouts.view', 'payroll.manage', 'payroll.view', 'hr.employees.view', 'hr.salary.view', 'hr.salary.manage', 'hr.payroll.view', 'hr.payroll.manage', 'hr.bank_details.view', 'hr.bank_details.manage', 'hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.self_view', 'hr.leave.self_manage', 'reports.view', 'commissions.view', 'commissions.pay', 'approvals.request'],
  HR: ['dashboard.view', 'employees.manage', 'employees.view', 'hr.employees.view', 'hr.employees.manage', 'hr.attendance.view', 'hr.attendance.manage', 'hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.view', 'hr.leave.manage', 'hr.leave.self_view', 'hr.leave.self_manage', 'reports.view', 'approvals.request'],
  CLIENT: ['dashboard.view', 'projects.view', 'services.view'],
};

const defaultRoles = [
  { name: 'Owner', code: 'OWNER' },
  { name: 'Admin', code: 'ADMIN' },
  { name: 'Sales', code: 'SALES' },
  { name: 'Employee', code: 'EMPLOYEE' },
  { name: 'Finance', code: 'FINANCE' },
  { name: 'HR', code: 'HR' },
  { name: 'Client', code: 'CLIENT' },
];

async function ensureWorkspacePermissionCatalog(tx: any) {
  const existingRows = await tx.select({ id: permissions.id, code: permissions.code }).from(permissions)
  const existingCodes = new Set(existingRows.map((permission: any) => permission.code))
  const newlyCreatedCodes = new Set<string>()

  for (const permission of defaultPermissionCatalog) {
    if (!existingCodes.has(permission.code)) {
      const [inserted] = await tx.insert(permissions).values({
        name: permission.name,
        code: permission.code,
        module: permission.module,
        description: permission.description,
      }).onConflictDoNothing().returning({ id: permissions.id, code: permissions.code })

      if (inserted) {
        existingCodes.add(inserted.code)
        newlyCreatedCodes.add(inserted.code)
      }
    }
  }

  const refreshedRows = await tx.select({ id: permissions.id, code: permissions.code }).from(permissions)
  return {
    permissionByCode: new Map(refreshedRows.map((permission: any) => [permission.code, permission.id])),
    newlyCreatedCodes,
  }
}

export async function initializeWorkspaceRbac(tx: any, workspaceId: string, ownerUserId?: string) {
  const defaultDepartments = [
    { name: 'Sales', code: 'SALES', description: 'Sales and business development' },
    { name: 'Services', code: 'SERVICES', description: 'Service delivery and operations' },
    { name: 'HR', code: 'HR', description: 'Human resources and people operations' },
    { name: 'Accounting', code: 'ACCOUNTING', description: 'Accounting and financial operations' },
    { name: 'Management', code: 'MANAGEMENT', description: 'Management and administration' },
  ];

  for (const department of defaultDepartments) {
    await tx.insert(departments).values({
      workspaceId,
      name: department.name,
      code: department.code,
      description: department.description,
      status: 'active',
    }).onConflictDoNothing();
  }

  const newlyCreatedRoleCodes = new Set<string>();

  for (const role of defaultRoles) {
    const insertedRoles = await tx.insert(roles).values({
      workspaceId,
      name: role.name,
      code: role.code,
      scope: 'workspace',
      isSystemRole: true,
      status: 'active',
    }).onConflictDoNothing().returning({ code: roles.code });

    if (insertedRoles[0]) {
      newlyCreatedRoleCodes.add(insertedRoles[0].code);
    }
  }

  const { permissionByCode, newlyCreatedCodes } = await ensureWorkspacePermissionCatalog(tx);

  for (const [roleCode, permissionCodes] of Object.entries(DEFAULT_ROLE_PERMISSION_CODES)) {
    const roleRows = await tx.select({ id: roles.id }).from(roles).where(and(eq(roles.workspaceId, workspaceId), eq(roles.code, roleCode)));
    const role = roleRows[0];
    if (!role) throw new Error(`RBAC role ${roleCode} was not created`);

    for (const permissionCode of permissionCodes) {
      if (newlyCreatedRoleCodes.has(roleCode) || newlyCreatedCodes.has(permissionCode)) {
        const permissionId = permissionByCode.get(permissionCode);
        if (!permissionId) throw new Error(`RBAC permission ${permissionCode} is missing`);
        await tx.insert(rolePermissions).values({
          roleId: role.id,
          permissionId,
        }).onConflictDoNothing();
      }
    }

    if (roleCode === 'OWNER' && ownerUserId) {
      await tx.insert(userRoles).values({
        workspaceId,
        userId: ownerUserId,
        roleId: role.id,
        status: 'active',
      }).onConflictDoNothing();
    }
  }
}

export async function restoreWorkspaceRbacDefaults(tx: any, workspaceId: string) {
  const { permissionByCode } = await ensureWorkspacePermissionCatalog(tx);

  for (const roleDefinition of defaultRoles) {
    const [existingRole] = await tx.select({ id: roles.id }).from(roles).where(and(
      eq(roles.workspaceId, workspaceId),
      eq(roles.code, roleDefinition.code),
    )).limit(1);
    const role = existingRole
      ? (await tx.update(roles).set({
          name: roleDefinition.name,
          scope: 'workspace',
          isSystemRole: true,
          status: 'active',
        }).where(eq(roles.id, existingRole.id)).returning({ id: roles.id }))[0]
      : (await tx.insert(roles).values({
          workspaceId,
          name: roleDefinition.name,
          code: roleDefinition.code,
          scope: 'workspace',
          isSystemRole: true,
          status: 'active',
        }).returning({ id: roles.id }))[0];

    if (!role) throw new Error(`Unable to restore default role ${roleDefinition.code}`);
    await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));

    const permissionIds = DEFAULT_ROLE_PERMISSION_CODES[roleDefinition.code]
      .map((permissionCode) => {
        const permissionId = permissionByCode.get(permissionCode);
        if (!permissionId) throw new Error(`RBAC permission ${permissionCode} is missing`);
        return { roleId: role.id, permissionId };
      });
    if (permissionIds.length > 0) {
      await tx.insert(rolePermissions).values(permissionIds).onConflictDoNothing();
    }
  }
}

export async function syncMembershipToRbac(tx: any, workspaceId: string, userId: string, membershipRole: string) {
  const roleCodeByMembership: Record<string, string> = {
    owner: 'OWNER',
    admin: 'ADMIN',
    manager: 'ADMIN',
    member: 'EMPLOYEE',
    employee: 'EMPLOYEE',
    sales: 'SALES',
    finance: 'FINANCE',
    hr: 'HR',
    client: 'CLIENT',
  };

  const roleCode = roleCodeByMembership[membershipRole.toLowerCase()];
  if (!roleCode) return null;

  const roleRows = await tx.select({ id: roles.id }).from(roles).where(and(
    eq(roles.workspaceId, workspaceId),
    eq(roles.code, roleCode),
    eq(roles.status, 'active'),
  )).limit(1);

  const role = roleRows[0];
  if (!role) return null;

  await tx.insert(userRoles).values({
    workspaceId,
    userId,
    roleId: role.id,
    status: 'active',
  }).onConflictDoNothing();

  return role;
}