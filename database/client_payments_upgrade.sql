-- Adds client payment links (a link the client pays through, any gateway), the gateway reference on payments (so one payment is never recorded twice),
-- and the company settings for delivery time, payment reminders after delivery and text messages. Idempotent: safe to run again.
-- On an existing database, after a backup:  psql "$DATABASE_URL" -f database/client_payments_upgrade.sql
ALTER TABLE "app_finance_payments" ADD COLUMN IF NOT EXISTS "external_ref" text;
CREATE UNIQUE INDEX IF NOT EXISTS "app_finance_payments_external_ref_unique" ON "app_finance_payments" USING btree ("workspace_id","external_ref") WHERE "app_finance_payments"."external_ref" is not null;

CREATE TABLE IF NOT EXISTS "app_invoice_payment_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"invoice_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"url" text NOT NULL,
	"label" text,
	"amount" numeric(14, 2),
	"currency" text NOT NULL,
	"external_ref" text,
	"status" text DEFAULT 'active' NOT NULL,
	"sent_at" timestamp with time zone,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_invoice_payment_links_provider_check" CHECK ("provider" in ('stripe', 'other')),
	CONSTRAINT "app_invoice_payment_links_status_check" CHECK ("status" in ('active', 'paid', 'cancelled'))
);
CREATE INDEX IF NOT EXISTS "app_invoice_payment_links_invoice_idx" ON "app_invoice_payment_links" USING btree ("workspace_id","invoice_id");
CREATE INDEX IF NOT EXISTS "app_invoice_payment_links_ref_idx" ON "app_invoice_payment_links" USING btree ("external_ref");

ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "delivery_days" integer;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "payment_reminder_days" integer;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "sms_clients" boolean DEFAULT false NOT NULL;
