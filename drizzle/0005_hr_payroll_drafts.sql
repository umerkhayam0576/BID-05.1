CREATE TABLE "app_hr_payroll_runs" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "period_month" date NOT NULL,
  "currency" text NOT NULL,
  "status" text DEFAULT 'draft' NOT NULL,
  "total_gross" numeric(14, 2) NOT NULL,
  "created_by_user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "app_hr_payroll_runs_workspace_month_currency_unique" UNIQUE ("workspace_id", "period_month", "currency"),
  CONSTRAINT "app_hr_payroll_runs_id_workspace_unique" UNIQUE ("id", "workspace_id"),
  CONSTRAINT "app_hr_payroll_runs_month_start_check" CHECK (EXTRACT(DAY FROM "period_month") = 1),
  CONSTRAINT "app_hr_payroll_runs_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "app_hr_payroll_runs_status_check" CHECK ("status" = 'draft'),
  CONSTRAINT "app_hr_payroll_runs_total_check" CHECK ("total_gross" > 0)
);
--> statement-breakpoint
CREATE TABLE "app_hr_payroll_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "payroll_run_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "employee_name" text NOT NULL,
  "employee_number" text,
  "gross_amount" numeric(14, 2) NOT NULL,
  "currency" text NOT NULL,
  "pay_frequency" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "app_hr_payroll_items_run_employee_unique" UNIQUE ("payroll_run_id", "employee_id"),
  CONSTRAINT "app_hr_payroll_items_workspace_run_fk" FOREIGN KEY ("payroll_run_id", "workspace_id")
    REFERENCES "app_hr_payroll_runs" ("id", "workspace_id") ON DELETE CASCADE,
  CONSTRAINT "app_hr_payroll_items_workspace_employee_fk" FOREIGN KEY ("employee_id", "workspace_id")
    REFERENCES "app_employees" ("id", "workspace_id") ON DELETE CASCADE,
  CONSTRAINT "app_hr_payroll_items_amount_check" CHECK ("gross_amount" > 0),
  CONSTRAINT "app_hr_payroll_items_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE INDEX "app_hr_payroll_runs_workspace_month_idx" ON "app_hr_payroll_runs" ("workspace_id", "period_month");
