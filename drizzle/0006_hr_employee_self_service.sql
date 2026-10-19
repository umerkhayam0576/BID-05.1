INSERT INTO "app_permissions" ("name", "code", "module", "description")
VALUES
  ('View Own Attendance', 'hr.attendance.self_view', 'HR', 'View the signed-in employee’s own attendance records.'),
  ('View Own Leave', 'hr.leave.self_view', 'HR', 'View the signed-in employee’s own leave requests.'),
  ('Request Own Leave', 'hr.leave.self_manage', 'HR', 'Submit leave requests for the signed-in employee.')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "app_role_permissions" ("role_id", "permission_id")
SELECT workspace_role."id", permission."id"
FROM "app_roles" AS workspace_role
JOIN "app_permissions" AS permission
  ON permission."code" IN (
    'hr.attendance.self_view',
    'hr.leave.self_view',
    'hr.leave.self_manage'
  )
WHERE workspace_role."code" IN ('OWNER', 'ADMIN', 'EMPLOYEE', 'FINANCE', 'HR')
ON CONFLICT DO NOTHING;
