ALTER TABLE "app_employees"
  ADD CONSTRAINT "app_employees_id_workspace_unique" UNIQUE ("id", "workspace_id");
--> statement-breakpoint
CREATE TABLE "app_employee_compensation" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "workspace_id" uuid NOT NULL,
  "employee_id" uuid NOT NULL,
  "effective_month" date NOT NULL,
  "gross_amount" numeric(14, 2) NOT NULL,
  "currency" text NOT NULL,
  "pay_frequency" text DEFAULT 'monthly' NOT NULL,
  "notes" text,
  "created_by_user_id" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "app_employee_compensation_employee_month_unique" UNIQUE ("employee_id", "effective_month"),
  CONSTRAINT "app_employee_compensation_workspace_employee_fk" FOREIGN KEY ("employee_id", "workspace_id")
    REFERENCES "app_employees" ("id", "workspace_id") ON DELETE CASCADE,
  CONSTRAINT "app_employee_compensation_positive_amount_check" CHECK ("gross_amount" > 0),
  CONSTRAINT "app_employee_compensation_month_start_check" CHECK (EXTRACT(DAY FROM "effective_month") = 1),
  CONSTRAINT "app_employee_compensation_currency_check" CHECK ("currency" ~ '^[A-Z]{3}$'),
  CONSTRAINT "app_employee_compensation_frequency_check" CHECK ("pay_frequency" IN ('hourly', 'weekly', 'biweekly', 'semimonthly', 'monthly', 'annual'))
);
