-- Upgrade for existing databases: lead contact details, ownership history, merge support, telephony, commissions, project operations, time tracking and background jobs.
-- BACK UP THE DATABASE FIRST. Idempotent: safe to run twice. Generated from database/schema.sql (2026-10-19).
-- Run: psql "$DATABASE_URL" -f database/leads_telephony_upgrade.sql
BEGIN;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "email" text;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "phone" text;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "website" text;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "created_by_user_id" text;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "merged_into_lead_id" uuid;
ALTER TABLE "app_sales_leads" ADD COLUMN IF NOT EXISTS "merged_at" timestamp with time zone;
ALTER TABLE "app_workspace_invitations" ADD COLUMN IF NOT EXISTS "client_id" uuid;
ALTER TABLE "app_workspace_invitations" ADD COLUMN IF NOT EXISTS "project_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
CREATE INDEX IF NOT EXISTS "app_workspace_invitations_client_idx" ON "app_workspace_invitations" USING btree ("workspace_id","client_id");
CREATE INDEX IF NOT EXISTS "app_sales_leads_email_idx" ON "app_sales_leads" USING btree ("workspace_id","email");
CREATE INDEX IF NOT EXISTS "app_sales_leads_phone_idx" ON "app_sales_leads" USING btree ("workspace_id","phone");
CREATE TABLE IF NOT EXISTS "app_sales_lead_ownership_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lead_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"from_owner_user_id" text,
	"to_owner_user_id" text,
	"changed_by_user_id" text NOT NULL,
	"reason" text,
	"commission_attribution" text DEFAULT 'unchanged' NOT NULL,
	"related_lead_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_sales_lead_ownership_events_type_check" CHECK ("app_sales_lead_ownership_events"."event_type" in ('created', 'reassigned', 'merged')),
	CONSTRAINT "app_sales_lead_ownership_events_attr_check" CHECK ("app_sales_lead_ownership_events"."commission_attribution" in ('unchanged', 'review_required'))
);
CREATE TABLE IF NOT EXISTS "app_commission_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"rate_percent" numeric(6, 3) NOT NULL,
	"basis" text DEFAULT 'collected_net_of_tax' NOT NULL,
	"repeat_window_months" integer,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_commission_policies_kind_check" CHECK ("app_commission_policies"."kind" in ('new_client', 'repeat_client')),
	CONSTRAINT "app_commission_policies_basis_check" CHECK ("app_commission_policies"."basis" in ('collected_net_of_tax')),
	CONSTRAINT "app_commission_policies_rate_check" CHECK ("app_commission_policies"."rate_percent" >= 0 and "app_commission_policies"."rate_percent" <= 100),
	CONSTRAINT "app_commission_policies_window_check" CHECK ("app_commission_policies"."repeat_window_months" is null or "app_commission_policies"."repeat_window_months" > 0),
	CONSTRAINT "app_commission_policies_interval_check" CHECK ("app_commission_policies"."effective_to" is null or "app_commission_policies"."effective_to" > "app_commission_policies"."effective_from")
);
CREATE TABLE IF NOT EXISTS "app_client_acquisitions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"lead_id" uuid,
	"acquirer_user_id" text NOT NULL,
	"account_manager_user_id" text NOT NULL,
	"first_project_id" uuid NOT NULL,
	"attribution_status" text DEFAULT 'confirmed' NOT NULL,
	"acquired_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_by_user_id" text,
	"resolution_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_client_acquisitions_client_unique" UNIQUE("workspace_id","client_id"),
	CONSTRAINT "app_client_acquisitions_status_check" CHECK ("app_client_acquisitions"."attribution_status" in ('confirmed', 'review_required'))
);
CREATE TABLE IF NOT EXISTS "app_commissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"invoice_id" uuid,
	"project_id" uuid,
	"client_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"recipient_user_id" text NOT NULL,
	"policy_id" uuid NOT NULL,
	"rate_percent" numeric(6, 3) NOT NULL,
	"basis" text NOT NULL,
	"base_amount" numeric(14, 2) NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"status" text NOT NULL,
	"status_note" text,
	"approved_by_user_id" text,
	"approved_at" timestamp with time zone,
	"paid_by_user_id" text,
	"paid_at" timestamp with time zone,
	"payout_reference" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_commissions_payment_kind_unique" UNIQUE("workspace_id","payment_id","kind"),
	CONSTRAINT "app_commissions_kind_check" CHECK ("app_commissions"."kind" in ('new_client', 'repeat_client')),
	CONSTRAINT "app_commissions_status_check" CHECK ("app_commissions"."status" in ('estimated', 'pending_eligibility', 'approved', 'payable', 'paid', 'reversed', 'disputed')),
	CONSTRAINT "app_commissions_amount_check" CHECK ("app_commissions"."amount" >= 0 and "app_commissions"."base_amount" >= 0),
	CONSTRAINT "app_commissions_currency_check" CHECK ("app_commissions"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_commission_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"commission_id" uuid NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"actor_user_id" text,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "app_telephony_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid,
	"lead_id" uuid,
	"owner_user_id" text,
	"provider" text NOT NULL,
	"provider_call_id" text,
	"direction" text NOT NULL,
	"from_number" text,
	"to_number" text,
	"external_number" text,
	"status" text DEFAULT 'initiated' NOT NULL,
	"source" text NOT NULL,
	"started_at" timestamp with time zone,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"duration_seconds" integer,
	"disposition" text,
	"notes" text,
	"recording_url" text,
	"error_detail" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_telephony_calls_provider_call_unique" UNIQUE("workspace_id","provider","provider_call_id"),
	CONSTRAINT "app_telephony_calls_direction_check" CHECK ("app_telephony_calls"."direction" in ('inbound', 'outbound')),
	CONSTRAINT "app_telephony_calls_status_check" CHECK ("app_telephony_calls"."status" in ('initiated', 'ringing', 'in_progress', 'completed', 'missed', 'no_answer', 'busy', 'voicemail', 'failed', 'cancelled')),
	CONSTRAINT "app_telephony_calls_source_check" CHECK ("app_telephony_calls"."source" in ('dial_link', 'manual', 'webhook')),
	CONSTRAINT "app_telephony_calls_duration_check" CHECK ("app_telephony_calls"."duration_seconds" is null or "app_telephony_calls"."duration_seconds" >= 0)
);
CREATE TABLE IF NOT EXISTS "app_telephony_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"webhook_token_hash" text NOT NULL,
	"webhook_secret_encrypted" text,
	"default_owner_user_id" text,
	"last_webhook_at" timestamp with time zone,
	"last_webhook_error" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_telephony_connections_token_unique" UNIQUE("webhook_token_hash"),
	CONSTRAINT "app_telephony_connections_provider_check" CHECK ("app_telephony_connections"."provider" in ('quo', 'callhippo', 'google_voice', 'generic_webhook', 'manual')),
	CONSTRAINT "app_telephony_connections_status_check" CHECK ("app_telephony_connections"."status" in ('pending', 'active', 'disabled'))
);
CREATE TABLE IF NOT EXISTS "app_telephony_do_not_call" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"phone_e164" text NOT NULL,
	"reason" text,
	"added_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_telephony_do_not_call_unique" UNIQUE("workspace_id","phone_e164")
);
CREATE TABLE IF NOT EXISTS "app_telephony_webhook_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"event_type" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_telephony_webhook_events_unique" UNIQUE("connection_id","event_key")
);
CREATE TABLE IF NOT EXISTS "app_project_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"start_rule" text DEFAULT 'none' NOT NULL,
	"deposit_percent" numeric(5, 2),
	"working_days" jsonb DEFAULT '[1,2,3,4,5]'::jsonb NOT NULL,
	"holidays" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"qa_required" boolean DEFAULT false NOT NULL,
	"notify_clients_by_email" boolean DEFAULT true NOT NULL,
	"acceptance_reminder_days" integer,
	"remind_clients" boolean DEFAULT false NOT NULL,
	"updated_by_user_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_project_settings_workspace_unique" UNIQUE("workspace_id"),
	CONSTRAINT "app_project_settings_rule_check" CHECK ("app_project_settings"."start_rule" in ('none', 'deposit', 'full_payment', 'purchase_order', 'credit_terms')),
	CONSTRAINT "app_project_settings_deposit_check" CHECK (("app_project_settings"."start_rule" <> 'deposit') or ("app_project_settings"."deposit_percent" is not null and "app_project_settings"."deposit_percent" > 0 and "app_project_settings"."deposit_percent" <= 100))
);
CREATE TABLE IF NOT EXISTS "app_project_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_user_id" text,
	"subject_user_id" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_project_events_type_check" CHECK ("app_project_events"."event_type" in ('activated', 'activation_override', 'purchase_order_recorded', 'credit_approved', 'assigned', 'queued'))
);
CREATE TABLE IF NOT EXISTS "app_time_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"project_id" uuid NOT NULL,
	"task_id" uuid,
	"note" text,
	"status" text DEFAULT 'running' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_resumed_at" timestamp with time zone,
	"accumulated_seconds" integer DEFAULT 0 NOT NULL,
	"stopped_at" timestamp with time zone,
	"original_seconds" integer,
	"approval_status" text DEFAULT 'open' NOT NULL,
	"reviewed_by_user_id" text,
	"reviewed_at" timestamp with time zone,
	"review_note" text,
	"billable" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_time_entries_status_check" CHECK ("app_time_entries"."status" in ('running', 'paused', 'stopped')),
	CONSTRAINT "app_time_entries_approval_check" CHECK ("app_time_entries"."approval_status" in ('open', 'submitted', 'approved', 'rejected')),
	CONSTRAINT "app_time_entries_seconds_check" CHECK ("app_time_entries"."accumulated_seconds" >= 0),
	CONSTRAINT "app_time_entries_running_check" CHECK (("app_time_entries"."status" = 'running') = ("app_time_entries"."last_resumed_at" is not null))
);
CREATE TABLE IF NOT EXISTS "app_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid,
	"kind" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 5 NOT NULL,
	"run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_at" timestamp with time zone,
	"last_error" text,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_jobs_dedupe_unique" UNIQUE("dedupe_key"),
	CONSTRAINT "app_jobs_status_check" CHECK ("app_jobs"."status" in ('queued', 'running', 'succeeded', 'failed', 'dead', 'blocked')),
	CONSTRAINT "app_jobs_attempts_check" CHECK ("app_jobs"."attempts" >= 0 and "app_jobs"."max_attempts" >= 1)
);
CREATE TABLE IF NOT EXISTS "app_scheduler_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"last_run_at" timestamp with time zone NOT NULL,
	"last_duration_ms" integer,
	"last_result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_error" text
);
CREATE TABLE IF NOT EXISTS "app_qa_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_qa_templates_workspace_name_unique" UNIQUE("workspace_id","name")
);
CREATE TABLE IF NOT EXISTS "app_deliverable_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deliverable_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"template_id" uuid,
	"template_name" text,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reviewer_user_id" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_deliverable_reviews_version_unique" UNIQUE("deliverable_id","version"),
	CONSTRAINT "app_deliverable_reviews_status_check" CHECK ("app_deliverable_reviews"."status" in ('in_progress', 'passed', 'failed'))
);
CREATE TABLE IF NOT EXISTS "app_deliverable_defects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"deliverable_id" uuid NOT NULL,
	"review_id" uuid,
	"review_item_id" text,
	"found_in_version" integer NOT NULL,
	"description" text NOT NULL,
	"severity" text DEFAULT 'major' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"found_by_user_id" text NOT NULL,
	"fixed_in_version" integer,
	"fixed_by_user_id" text,
	"fix_note" text,
	"verified_by_user_id" text,
	"waived_by_user_id" text,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_deliverable_defects_review_item_unique" UNIQUE("review_id","review_item_id"),
	CONSTRAINT "app_deliverable_defects_severity_check" CHECK ("app_deliverable_defects"."severity" in ('minor', 'major', 'critical')),
	CONSTRAINT "app_deliverable_defects_status_check" CHECK ("app_deliverable_defects"."status" in ('open', 'fixed', 'verified', 'waived'))
);
CREATE TABLE IF NOT EXISTS "app_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"deliverable_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"published_by_user_id" text NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "app_delivery_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_user_id" text,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_delivery_events_type_check" CHECK ("app_delivery_events"."event_type" in ('published', 'email_sent', 'viewed', 'downloaded', 'accepted', 'revision_requested', 'reminder_sent'))
);
ALTER TABLE "app_project_deliverables" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;
ALTER TABLE "app_project_deliverables" ADD COLUMN IF NOT EXISTS "approved_by_user_id" text;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "qa_required" boolean DEFAULT false NOT NULL;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "notify_clients_by_email" boolean DEFAULT true NOT NULL;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "acceptance_reminder_days" integer;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "remind_clients" boolean DEFAULT false NOT NULL;
CREATE INDEX IF NOT EXISTS "app_commission_events_commission_idx" ON "app_commission_events" USING btree ("workspace_id","commission_id","created_at");
CREATE INDEX IF NOT EXISTS "app_commission_policies_lookup_idx" ON "app_commission_policies" USING btree ("workspace_id","kind","effective_from");
CREATE INDEX IF NOT EXISTS "app_commissions_recipient_idx" ON "app_commissions" USING btree ("workspace_id","recipient_user_id","status");
CREATE INDEX IF NOT EXISTS "app_commissions_status_idx" ON "app_commissions" USING btree ("workspace_id","status","created_at");
CREATE INDEX IF NOT EXISTS "app_deliverable_defects_deliverable_idx" ON "app_deliverable_defects" USING btree ("workspace_id","deliverable_id","status");
CREATE INDEX IF NOT EXISTS "app_deliveries_deliverable_idx" ON "app_deliveries" USING btree ("workspace_id","deliverable_id","published_at");
CREATE INDEX IF NOT EXISTS "app_delivery_events_delivery_idx" ON "app_delivery_events" USING btree ("workspace_id","delivery_id","created_at");
CREATE INDEX IF NOT EXISTS "app_jobs_due_idx" ON "app_jobs" USING btree ("status","run_at");
CREATE INDEX IF NOT EXISTS "app_jobs_workspace_idx" ON "app_jobs" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_project_events_project_idx" ON "app_project_events" USING btree ("workspace_id","project_id","created_at");
CREATE INDEX IF NOT EXISTS "app_sales_lead_ownership_events_lead_idx" ON "app_sales_lead_ownership_events" USING btree ("workspace_id","lead_id","created_at");
CREATE INDEX IF NOT EXISTS "app_telephony_calls_lead_idx" ON "app_telephony_calls" USING btree ("workspace_id","lead_id","created_at");
CREATE INDEX IF NOT EXISTS "app_telephony_calls_owner_idx" ON "app_telephony_calls" USING btree ("workspace_id","owner_user_id","created_at");
CREATE INDEX IF NOT EXISTS "app_telephony_connections_workspace_idx" ON "app_telephony_connections" USING btree ("workspace_id");
CREATE UNIQUE INDEX IF NOT EXISTS "app_time_entries_one_active_idx" ON "app_time_entries" USING btree ("workspace_id","user_id") WHERE "app_time_entries"."status" in ('running', 'paused');
CREATE INDEX IF NOT EXISTS "app_time_entries_user_idx" ON "app_time_entries" USING btree ("workspace_id","user_id","started_at");
CREATE INDEX IF NOT EXISTS "app_time_entries_project_idx" ON "app_time_entries" USING btree ("workspace_id","project_id");
COMMIT;
