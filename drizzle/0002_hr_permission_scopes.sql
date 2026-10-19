INSERT INTO "app_permissions" ("name", "code", "module", "description")
VALUES
  ('View HR Employee Records', 'hr.employees.view', 'HR', 'View non-sensitive employee profiles and employment records.'),
  ('Manage HR Employee Records', 'hr.employees.manage', 'HR', 'Create and update employee profiles and employment records.'),
  ('View Compensation', 'hr.salary.view', 'HR', 'View employee compensation and salary history.'),
  ('Manage Compensation', 'hr.salary.manage', 'HR', 'Create and update employee compensation records.'),
  ('View HR Payroll', 'hr.payroll.view', 'HR', 'View HR payroll runs and payroll records.'),
  ('Manage HR Payroll', 'hr.payroll.manage', 'HR', 'Prepare and manage HR payroll runs.'),
  ('View HR Attendance', 'hr.attendance.view', 'HR', 'View employee attendance and time records.'),
  ('Manage HR Attendance', 'hr.attendance.manage', 'HR', 'Manage attendance records, schedules, and corrections.'),
  ('View HR Leave', 'hr.leave.view', 'HR', 'View leave requests and balances.'),
  ('Manage HR Leave', 'hr.leave.manage', 'HR', 'Manage leave policies, balances, and approvals.'),
  ('View Employee Bank Details', 'hr.bank_details.view', 'HR', 'View protected employee payment details.'),
  ('Manage Employee Bank Details', 'hr.bank_details.manage', 'HR', 'Create and update protected employee payment details.')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "app_role_permissions" ("role_id", "permission_id")
SELECT workspace_role."id", permission."id"
FROM "app_roles" AS workspace_role
JOIN (
  VALUES
    ('OWNER', 'hr.employees.view'),
    ('OWNER', 'hr.employees.manage'),
    ('OWNER', 'hr.salary.view'),
    ('OWNER', 'hr.salary.manage'),
    ('OWNER', 'hr.payroll.view'),
    ('OWNER', 'hr.payroll.manage'),
    ('OWNER', 'hr.attendance.view'),
    ('OWNER', 'hr.attendance.manage'),
    ('OWNER', 'hr.leave.view'),
    ('OWNER', 'hr.leave.manage'),
    ('OWNER', 'hr.bank_details.view'),
    ('OWNER', 'hr.bank_details.manage'),
    ('ADMIN', 'hr.employees.view'),
    ('ADMIN', 'hr.employees.manage'),
    ('ADMIN', 'hr.salary.view'),
    ('ADMIN', 'hr.salary.manage'),
    ('ADMIN', 'hr.payroll.view'),
    ('ADMIN', 'hr.payroll.manage'),
    ('ADMIN', 'hr.attendance.view'),
    ('ADMIN', 'hr.attendance.manage'),
    ('ADMIN', 'hr.leave.view'),
    ('ADMIN', 'hr.leave.manage'),
    ('ADMIN', 'hr.bank_details.view'),
    ('ADMIN', 'hr.bank_details.manage'),
    ('FINANCE', 'hr.employees.view'),
    ('FINANCE', 'hr.salary.view'),
    ('FINANCE', 'hr.salary.manage'),
    ('FINANCE', 'hr.payroll.view'),
    ('FINANCE', 'hr.payroll.manage'),
    ('FINANCE', 'hr.bank_details.view'),
    ('FINANCE', 'hr.bank_details.manage'),
    ('HR', 'hr.employees.view'),
    ('HR', 'hr.employees.manage'),
    ('HR', 'hr.attendance.view'),
    ('HR', 'hr.attendance.manage'),
    ('HR', 'hr.leave.view'),
    ('HR', 'hr.leave.manage')
) AS defaults("role_code", "permission_code")
  ON defaults."role_code" = workspace_role."code"
JOIN "app_permissions" AS permission
  ON permission."code" = defaults."permission_code"
WHERE workspace_role."workspace_id" IS NOT NULL
  AND workspace_role."is_system_role" = true
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
