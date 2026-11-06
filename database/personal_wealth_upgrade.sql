-- Adds what the Personal Wealth Hub needs to run on real records: where a personal account came from (a person's own entry, or the labelled demo bank)
-- and the record of money put into a company or repaid by it. Idempotent: safe to run again.
-- On an existing database, after a backup:  psql "$DATABASE_URL" -f database/personal_wealth_upgrade.sql
ALTER TABLE "app_personal_accounts" ADD COLUMN IF NOT EXISTS "provider" text;
ALTER TABLE "app_personal_accounts" ADD COLUMN IF NOT EXISTS "institution_name" text;

CREATE TABLE IF NOT EXISTS "app_personal_wealth_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid,
	"kind" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"event_date" date NOT NULL,
	"account_id" uuid,
	"reference" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_personal_wealth_events_kind_check" CHECK ("kind" in ('capital_contribution', 'loan_repayment')),
	CONSTRAINT "app_personal_wealth_events_amount_check" CHECK ("amount" > 0)
);
CREATE INDEX IF NOT EXISTS "app_personal_wealth_events_user_idx" ON "app_personal_wealth_events" USING btree ("user_id","event_date");
