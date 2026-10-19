CREATE TABLE "app_hr_attendance" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "attendance_date" date NOT NULL,
  "status" text DEFAULT 'present' NOT NULL,
  "clock_in" timestamp with time zone,
  "clock_out" timestamp with time zone,
  "notes" text,
  "recorded_by_user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "app_hr_attendance_employee_date_unique" UNIQUE ("employee_id", "attendance_date"),
  CONSTRAINT "app_hr_attendance_workspace_employee_fk" FOREIGN KEY ("employee_id", "workspace_id")
    REFERENCES "app_employees" ("id", "workspace_id") ON DELETE CASCADE,
  CONSTRAINT "app_hr_attendance_status_check" CHECK ("status" IN ('present', 'absent', 'late', 'half_day', 'remote')),
  CONSTRAINT "app_hr_attendance_clock_order_check" CHECK ("clock_out" IS NULL OR "clock_in" IS NULL OR "clock_out" >= "clock_in")
);
--> statement-breakpoint
CREATE TABLE "app_hr_leave_requests" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "leave_type" text NOT NULL,
  "start_date" date NOT NULL,
  "end_date" date NOT NULL,
  "reason" text,
  "status" text DEFAULT 'pending' NOT NULL,
  "reviewed_by_user_id" text,
  "reviewed_at" timestamp with time zone,
  "review_note" text,
  "created_by_user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "app_hr_leave_requests_workspace_employee_fk" FOREIGN KEY ("employee_id", "workspace_id")
    REFERENCES "app_employees" ("id", "workspace_id") ON DELETE CASCADE,
  CONSTRAINT "app_hr_leave_requests_dates_check" CHECK ("end_date" >= "start_date"),
  CONSTRAINT "app_hr_leave_requests_type_check" CHECK ("leave_type" IN ('annual', 'sick', 'unpaid', 'other')),
  CONSTRAINT "app_hr_leave_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'declined', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX "app_hr_attendance_workspace_date_idx" ON "app_hr_attendance" ("workspace_id", "attendance_date");
--> statement-breakpoint
CREATE INDEX "app_hr_leave_requests_workspace_dates_idx" ON "app_hr_leave_requests" ("workspace_id", "start_date", "end_date");
