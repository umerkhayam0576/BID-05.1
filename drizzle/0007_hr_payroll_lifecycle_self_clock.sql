ALTER TABLE "app_hr_payroll_runs" DROP CONSTRAINT "app_hr_payroll_runs_status_check";
--> statement-breakpoint
ALTER TABLE "app_hr_payroll_runs" ADD COLUMN "approved_by_user_id" text;
--> statement-breakpoint
ALTER TABLE "app_hr_payroll_runs" ADD COLUMN "approved_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app_hr_payroll_runs" ADD COLUMN "paid_by_user_id" text;
--> statement-breakpoint
ALTER TABLE "app_hr_payroll_runs" ADD COLUMN "paid_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "app_hr_payroll_runs" ADD CONSTRAINT "app_hr_payroll_runs_status_check" CHECK ("status" IN ('draft', 'approved', 'paid', 'cancelled'));
--> statement-breakpoint
INSERT INTO "app_permissions" ("name", "code", "module", "description")
VALUES
  ('Record Own Attendance', 'hr.attendance.self_manage', 'HR', 'Clock in and out for the signed-in employee.')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
INSERT INTO "app_role_permissions" ("role_id", "permission_id")
SELECT workspace_role."id", permission."id"
FROM "app_roles" AS workspace_role
JOIN "app_permissions" AS permission ON permission."code" = 'hr.attendance.self_manage'
WHERE workspace_role."code" IN ('OWNER', 'ADMIN', 'EMPLOYEE', 'FINANCE', 'HR')
ON CONFLICT DO NOTHING;
