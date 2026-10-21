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
CREATE TABLE IF NOT EXISTS "app_approval_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_type" text NOT NULL,
	"name" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"mode" text NOT NULL,
	"required_count" integer,
	"eligible_roles" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"eligible_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"stages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"amount_min" numeric(16, 2),
	"amount_max" numeric(16, 2),
	"currency" text,
	"category" text,
	"risk_class" text DEFAULT 'standard' NOT NULL,
	"allow_requester_approve" boolean DEFAULT false NOT NULL,
	"allow_beneficiary_approve" boolean DEFAULT false NOT NULL,
	"deadline_hours" integer,
	"reminder_hours_before" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"timeout_behavior" text DEFAULT 'escalate' NOT NULL,
	"escalation_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"backup_user_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"pre_authorized_continue" boolean DEFAULT false NOT NULL,
	"continue_min_approvals" integer DEFAULT 1 NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_approval_policies_version_unique" UNIQUE("workspace_id","request_type","name","version"),
	CONSTRAINT "app_approval_policies_status_check" CHECK ("app_approval_policies"."status" in ('active', 'superseded')),
	CONSTRAINT "app_approval_policies_mode_check" CHECK ("app_approval_policies"."mode" in ('single', 'n_of_m', 'majority', 'unanimous', 'sequential')),
	CONSTRAINT "app_approval_policies_risk_check" CHECK ("app_approval_policies"."risk_class" in ('low', 'standard', 'high', 'critical')),
	CONSTRAINT "app_approval_policies_timeout_check" CHECK ("app_approval_policies"."timeout_behavior" in ('escalate', 'expire', 'continue')),
	CONSTRAINT "app_approval_policies_continue_check" CHECK ("app_approval_policies"."timeout_behavior" <> 'continue' or ("app_approval_policies"."risk_class" = 'low' and "app_approval_policies"."pre_authorized_continue")),
	CONSTRAINT "app_approval_policies_currency_check" CHECK ("app_approval_policies"."currency" is null or "app_approval_policies"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "app_approval_policies_limits_currency_check" CHECK (("app_approval_policies"."amount_min" is null and "app_approval_policies"."amount_max" is null) or "app_approval_policies"."currency" is not null),
	CONSTRAINT "app_approval_policies_bounds_check" CHECK ("app_approval_policies"."amount_max" is null or "app_approval_policies"."amount_min" is null or "app_approval_policies"."amount_max" > "app_approval_policies"."amount_min")
);
CREATE TABLE IF NOT EXISTS "app_approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_type" text NOT NULL,
	"title" text NOT NULL,
	"linked_entity_type" text,
	"linked_entity_id" text,
	"requester_user_id" text NOT NULL,
	"beneficiary_user_id" text,
	"amount" numeric(16, 2),
	"currency" text,
	"category" text,
	"justification" text,
	"policy_id" uuid NOT NULL,
	"policy_snapshot" jsonb NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"execution_state" text DEFAULT 'not_started' NOT NULL,
	"execution_note" text,
	"current_stage" integer DEFAULT 0 NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deadline_at" timestamp with time zone,
	"escalated_at" timestamp with time zone,
	"decided_at" timestamp with time zone,
	"executed_at" timestamp with time zone,
	"approval_basis" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_approval_requests_idempotency_unique" UNIQUE("workspace_id","idempotency_key"),
	CONSTRAINT "app_approval_requests_state_check" CHECK ("app_approval_requests"."state" in ('pending', 'approved', 'rejected', 'cancelled', 'expired', 'needs_revision')),
	CONSTRAINT "app_approval_requests_execution_check" CHECK ("app_approval_requests"."execution_state" in ('not_started', 'not_applicable', 'scheduled', 'executing', 'completed', 'failed')),
	CONSTRAINT "app_approval_requests_basis_check" CHECK ("app_approval_requests"."approval_basis" is null or "app_approval_requests"."approval_basis" in ('votes', 'policy_continuation')),
	CONSTRAINT "app_approval_requests_amount_check" CHECK ("app_approval_requests"."amount" is null or "app_approval_requests"."amount" >= 0),
	CONSTRAINT "app_approval_requests_exec_after_approval_check" CHECK ("app_approval_requests"."execution_state" in ('not_started', 'not_applicable') or "app_approval_requests"."state" = 'approved')
);
CREATE TABLE IF NOT EXISTS "app_approval_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"stage" integer DEFAULT 0 NOT NULL,
	"slot_user_id" text NOT NULL,
	"actor_user_id" text NOT NULL,
	"delegation_id" uuid,
	"decision" text NOT NULL,
	"comment" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_approval_decisions_slot_unique" UNIQUE("request_id","stage","slot_user_id"),
	CONSTRAINT "app_approval_decisions_actor_unique" UNIQUE("request_id","stage","actor_user_id"),
	CONSTRAINT "app_approval_decisions_decision_check" CHECK ("app_approval_decisions"."decision" in ('approve', 'reject', 'request_revision'))
);
CREATE TABLE IF NOT EXISTS "app_approval_delegations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"delegator_user_id" text NOT NULL,
	"delegate_user_id" text NOT NULL,
	"scope" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" text DEFAULT 'pending_acceptance' NOT NULL,
	"reason" text,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_approval_delegations_status_check" CHECK ("app_approval_delegations"."status" in ('pending_acceptance', 'active', 'declined', 'revoked')),
	CONSTRAINT "app_approval_delegations_window_check" CHECK ("app_approval_delegations"."ends_at" > "app_approval_delegations"."starts_at"),
	CONSTRAINT "app_approval_delegations_not_self_check" CHECK ("app_approval_delegations"."delegator_user_id" <> "app_approval_delegations"."delegate_user_id")
);
CREATE TABLE IF NOT EXISTS "app_approval_absences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_approval_absences_window_check" CHECK ("app_approval_absences"."ends_at" > "app_approval_absences"."starts_at")
);
CREATE TABLE IF NOT EXISTS "app_charity_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_user_id" text NOT NULL,
	"recipient_name" text NOT NULL,
	"recipient_details" text,
	"category" text,
	"purpose" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"account_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_charity_requests_status_check" CHECK ("app_charity_requests"."status" in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')),
	CONSTRAINT "app_charity_requests_amount_check" CHECK ("app_charity_requests"."amount" > 0)
);
CREATE TABLE IF NOT EXISTS "app_charity_mandates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"created_by_user_id" text NOT NULL,
	"recipient_name" text NOT NULL,
	"recipient_details" text,
	"category" text,
	"purpose" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"frequency" text NOT NULL,
	"start_date" date NOT NULL,
	"total_occurrences" integer NOT NULL,
	"occurrences_done" integer DEFAULT 0 NOT NULL,
	"occurrences_skipped" integer DEFAULT 0 NOT NULL,
	"account_id" uuid,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"approval_request_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_charity_mandates_status_check" CHECK ("app_charity_mandates"."status" in ('pending_approval', 'active', 'paused', 'completed', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_charity_mandates_frequency_check" CHECK ("app_charity_mandates"."frequency" in ('weekly', 'monthly', 'quarterly', 'yearly')),
	CONSTRAINT "app_charity_mandates_amount_check" CHECK ("app_charity_mandates"."amount" > 0),
	CONSTRAINT "app_charity_mandates_limit_check" CHECK ("app_charity_mandates"."total_occurrences" between 1 and 240 and "app_charity_mandates"."occurrences_done" + "app_charity_mandates"."occurrences_skipped" <= "app_charity_mandates"."total_occurrences")
);
CREATE TABLE IF NOT EXISTS "app_charity_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"request_id" uuid,
	"mandate_id" uuid,
	"due_date" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"account_id" uuid,
	"status" text DEFAULT 'blocked' NOT NULL,
	"transaction_id" uuid,
	"note" text,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_charity_payments_request_unique" UNIQUE("request_id"),
	CONSTRAINT "app_charity_payments_mandate_date_unique" UNIQUE("mandate_id","due_date"),
	CONSTRAINT "app_charity_payments_status_check" CHECK ("app_charity_payments"."status" in ('posted', 'blocked')),
	CONSTRAINT "app_charity_payments_source_check" CHECK (("app_charity_payments"."request_id" is null) <> ("app_charity_payments"."mandate_id" is null)),
	CONSTRAINT "app_charity_payments_amount_check" CHECK ("app_charity_payments"."amount" > 0)
);
CREATE TABLE IF NOT EXISTS "app_company_loan_installments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"schedule_version" integer DEFAULT 1 NOT NULL,
	"sequence" integer NOT NULL,
	"due_date" date NOT NULL,
	"principal_due" numeric(14, 2) NOT NULL,
	"interest_due" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_due" numeric(14, 2) NOT NULL,
	"paid_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_company_loan_installments_sequence_unique" UNIQUE("loan_id","schedule_version","sequence"),
	CONSTRAINT "app_company_loan_installments_status_check" CHECK ("app_company_loan_installments"."status" in ('scheduled', 'partial', 'paid', 'superseded')),
	CONSTRAINT "app_company_loan_installments_amount_check" CHECK ("app_company_loan_installments"."total_due" >= 0 and "app_company_loan_installments"."paid_amount" >= 0)
);
CREATE TABLE IF NOT EXISTS "app_company_loan_restructures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"loan_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"new_term_months" integer NOT NULL,
	"effective_date" date NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"balance_at_request" numeric(14, 2) NOT NULL,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_company_loan_restructures_status_check" CHECK ("app_company_loan_restructures"."status" in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_company_loan_restructures_term_check" CHECK ("app_company_loan_restructures"."new_term_months" between 1 and 120)
);
CREATE TABLE IF NOT EXISTS "app_ledger_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"account_type" text NOT NULL,
	"currency" text NOT NULL,
	"finance_account_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_ledger_accounts_workspace_code_unique" UNIQUE("workspace_id","code"),
	CONSTRAINT "app_ledger_accounts_finance_account_unique" UNIQUE("finance_account_id"),
	CONSTRAINT "app_ledger_accounts_type_check" CHECK ("app_ledger_accounts"."account_type" in ('asset', 'liability', 'equity', 'income', 'expense')),
	CONSTRAINT "app_ledger_accounts_currency_check" CHECK ("app_ledger_accounts"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_journal_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"entry_number" integer NOT NULL,
	"entry_date" date NOT NULL,
	"memo" text NOT NULL,
	"currency" text NOT NULL,
	"source_type" text NOT NULL,
	"source_id" text,
	"reversal_of_id" uuid,
	"created_by_user_id" text,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_journal_entries_workspace_number_unique" UNIQUE("workspace_id","entry_number"),
	CONSTRAINT "app_journal_entries_idempotency_unique" UNIQUE("workspace_id","idempotency_key"),
	CONSTRAINT "app_journal_entries_reversal_unique" UNIQUE("reversal_of_id"),
	CONSTRAINT "app_journal_entries_currency_check" CHECK ("app_journal_entries"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_journal_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"entry_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"debit" numeric(16, 2) DEFAULT '0' NOT NULL,
	"credit" numeric(16, 2) DEFAULT '0' NOT NULL,
	"dimension" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "app_journal_lines_one_side_check" CHECK ("app_journal_lines"."debit" >= 0 and "app_journal_lines"."credit" >= 0 and (("app_journal_lines"."debit" > 0) <> ("app_journal_lines"."credit" > 0)))
);
CREATE TABLE IF NOT EXISTS "app_budgets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"category" text,
	"cost_centre" text,
	"currency" text NOT NULL,
	"period_start" date NOT NULL,
	"period_end" date NOT NULL,
	"limit_amount" numeric(16, 2) NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_budgets_status_check" CHECK ("app_budgets"."status" in ('active', 'closed')),
	CONSTRAINT "app_budgets_limit_check" CHECK ("app_budgets"."limit_amount" > 0),
	CONSTRAINT "app_budgets_period_check" CHECK ("app_budgets"."period_end" >= "app_budgets"."period_start"),
	CONSTRAINT "app_budgets_currency_check" CHECK ("app_budgets"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_budget_changes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"budget_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"old_limit" numeric(16, 2) NOT NULL,
	"new_limit" numeric(16, 2) NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_budget_changes_status_check" CHECK ("app_budget_changes"."status" in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_budget_changes_limit_check" CHECK ("app_budget_changes"."new_limit" > 0)
);
CREATE TABLE IF NOT EXISTS "app_payment_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_user_id" text NOT NULL,
	"payee_name" text NOT NULL,
	"payee_details" text,
	"category" text,
	"cost_centre" text,
	"budget_id" uuid,
	"amount" numeric(16, 2) NOT NULL,
	"currency" text NOT NULL,
	"purpose" text NOT NULL,
	"over_budget" boolean DEFAULT false NOT NULL,
	"over_budget_reason" text,
	"account_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"paid_at" timestamp with time zone,
	"transaction_id" uuid,
	"journal_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_payment_requests_status_check" CHECK ("app_payment_requests"."status" in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')),
	CONSTRAINT "app_payment_requests_amount_check" CHECK ("app_payment_requests"."amount" > 0),
	CONSTRAINT "app_payment_requests_currency_check" CHECK ("app_payment_requests"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_distributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_user_id" text NOT NULL,
	"currency" text NOT NULL,
	"total_amount" numeric(16, 2) NOT NULL,
	"reason" text NOT NULL,
	"account_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"paid_at" timestamp with time zone,
	"journal_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_distributions_status_check" CHECK ("app_distributions"."status" in ('pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'paid')),
	CONSTRAINT "app_distributions_amount_check" CHECK ("app_distributions"."total_amount" > 0),
	CONSTRAINT "app_distributions_currency_check" CHECK ("app_distributions"."currency" ~ '^[A-Z]{3}$')
);
CREATE TABLE IF NOT EXISTS "app_distribution_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"distribution_id" uuid NOT NULL,
	"partner_user_id" text NOT NULL,
	"profit_share_percent" numeric(7, 4) NOT NULL,
	"amount" numeric(16, 2) NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"transaction_id" uuid,
	"paid_at" timestamp with time zone,
	CONSTRAINT "app_distribution_lines_partner_unique" UNIQUE("distribution_id","partner_user_id"),
	CONSTRAINT "app_distribution_lines_status_check" CHECK ("app_distribution_lines"."status" in ('pending', 'paid')),
	CONSTRAINT "app_distribution_lines_amount_check" CHECK ("app_distribution_lines"."amount" >= 0)
);
CREATE TABLE IF NOT EXISTS "app_manual_journal_proposals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requester_user_id" text NOT NULL,
	"entry_date" date NOT NULL,
	"memo" text NOT NULL,
	"reason" text NOT NULL,
	"currency" text NOT NULL,
	"total_amount" numeric(16, 2) NOT NULL,
	"lines" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"journal_entry_id" uuid,
	"applied_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_manual_journal_proposals_status_check" CHECK ("app_manual_journal_proposals"."status" in ('pending', 'applied', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_manual_journal_proposals_amount_check" CHECK ("app_manual_journal_proposals"."total_amount" > 0)
);
CREATE TABLE IF NOT EXISTS "app_automation_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"key" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"params" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_automation_settings_workspace_key_unique" UNIQUE("workspace_id","key")
);
CREATE TABLE IF NOT EXISTS "app_support_access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"support_user_id" text NOT NULL,
	"reason" text NOT NULL,
	"requested_hours" integer NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"approval_request_id" uuid,
	"activated_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_by_user_id" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_support_access_grants_status_check" CHECK ("app_support_access_grants"."status" in ('requested', 'active', 'rejected', 'revoked', 'expired', 'cancelled')),
	CONSTRAINT "app_support_access_grants_hours_check" CHECK ("app_support_access_grants"."requested_hours" between 1 and 24)
);
CREATE TABLE IF NOT EXISTS "app_security_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" text NOT NULL,
	"workspace_attempted" text,
	"event_type" text NOT NULL,
	"method" text NOT NULL,
	"route" text NOT NULL,
	"status" integer NOT NULL,
	"ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
ALTER TABLE "app_project_deliverables" ADD COLUMN IF NOT EXISTS "approved_at" timestamp with time zone;
ALTER TABLE "app_project_deliverables" ADD COLUMN IF NOT EXISTS "approved_by_user_id" text;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "qa_required" boolean DEFAULT false NOT NULL;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "notify_clients_by_email" boolean DEFAULT true NOT NULL;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "acceptance_reminder_days" integer;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "remind_clients" boolean DEFAULT false NOT NULL;
CREATE INDEX IF NOT EXISTS "app_approval_absences_user_idx" ON "app_approval_absences" USING btree ("workspace_id","user_id","ends_at");
CREATE INDEX IF NOT EXISTS "app_approval_decisions_request_idx" ON "app_approval_decisions" USING btree ("workspace_id","request_id");
CREATE INDEX IF NOT EXISTS "app_approval_delegations_delegator_idx" ON "app_approval_delegations" USING btree ("workspace_id","delegator_user_id","status");
CREATE INDEX IF NOT EXISTS "app_approval_delegations_delegate_idx" ON "app_approval_delegations" USING btree ("workspace_id","delegate_user_id","status");
CREATE INDEX IF NOT EXISTS "app_approval_policies_lookup_idx" ON "app_approval_policies" USING btree ("workspace_id","request_type","status");
CREATE INDEX IF NOT EXISTS "app_approval_requests_state_idx" ON "app_approval_requests" USING btree ("workspace_id","state","deadline_at");
CREATE INDEX IF NOT EXISTS "app_approval_requests_requester_idx" ON "app_approval_requests" USING btree ("workspace_id","requester_user_id");
CREATE INDEX IF NOT EXISTS "app_approval_requests_linked_idx" ON "app_approval_requests" USING btree ("workspace_id","linked_entity_type","linked_entity_id");
CREATE INDEX IF NOT EXISTS "app_budget_changes_budget_idx" ON "app_budget_changes" USING btree ("workspace_id","budget_id","status");
CREATE INDEX IF NOT EXISTS "app_budgets_workspace_idx" ON "app_budgets" USING btree ("workspace_id","status","currency");
CREATE INDEX IF NOT EXISTS "app_charity_mandates_workspace_idx" ON "app_charity_mandates" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_charity_payments_workspace_idx" ON "app_charity_payments" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_charity_requests_workspace_idx" ON "app_charity_requests" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_commission_events_commission_idx" ON "app_commission_events" USING btree ("workspace_id","commission_id","created_at");
CREATE INDEX IF NOT EXISTS "app_commission_policies_lookup_idx" ON "app_commission_policies" USING btree ("workspace_id","kind","effective_from");
CREATE INDEX IF NOT EXISTS "app_commissions_recipient_idx" ON "app_commissions" USING btree ("workspace_id","recipient_user_id","status");
CREATE INDEX IF NOT EXISTS "app_commissions_status_idx" ON "app_commissions" USING btree ("workspace_id","status","created_at");
CREATE INDEX IF NOT EXISTS "app_company_loan_installments_loan_idx" ON "app_company_loan_installments" USING btree ("workspace_id","loan_id","status","due_date");
CREATE INDEX IF NOT EXISTS "app_company_loan_restructures_loan_idx" ON "app_company_loan_restructures" USING btree ("workspace_id","loan_id","status");
CREATE INDEX IF NOT EXISTS "app_deliverable_defects_deliverable_idx" ON "app_deliverable_defects" USING btree ("workspace_id","deliverable_id","status");
CREATE INDEX IF NOT EXISTS "app_deliveries_deliverable_idx" ON "app_deliveries" USING btree ("workspace_id","deliverable_id","published_at");
CREATE INDEX IF NOT EXISTS "app_delivery_events_delivery_idx" ON "app_delivery_events" USING btree ("workspace_id","delivery_id","created_at");
CREATE INDEX IF NOT EXISTS "app_distributions_workspace_idx" ON "app_distributions" USING btree ("workspace_id","status","currency");
CREATE INDEX IF NOT EXISTS "app_jobs_due_idx" ON "app_jobs" USING btree ("status","run_at");
CREATE INDEX IF NOT EXISTS "app_jobs_workspace_idx" ON "app_jobs" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_journal_entries_source_idx" ON "app_journal_entries" USING btree ("workspace_id","source_type","source_id");
CREATE INDEX IF NOT EXISTS "app_journal_lines_entry_idx" ON "app_journal_lines" USING btree ("entry_id");
CREATE INDEX IF NOT EXISTS "app_journal_lines_account_idx" ON "app_journal_lines" USING btree ("workspace_id","account_id");
CREATE INDEX IF NOT EXISTS "app_payment_requests_workspace_idx" ON "app_payment_requests" USING btree ("workspace_id","status","currency");
CREATE INDEX IF NOT EXISTS "app_payment_requests_budget_idx" ON "app_payment_requests" USING btree ("budget_id","status");
CREATE INDEX IF NOT EXISTS "app_project_events_project_idx" ON "app_project_events" USING btree ("workspace_id","project_id","created_at");
CREATE INDEX IF NOT EXISTS "app_sales_lead_ownership_events_lead_idx" ON "app_sales_lead_ownership_events" USING btree ("workspace_id","lead_id","created_at");
CREATE INDEX IF NOT EXISTS "app_security_events_user_idx" ON "app_security_events" USING btree ("user_id","created_at");
CREATE INDEX IF NOT EXISTS "app_security_events_workspace_idx" ON "app_security_events" USING btree ("workspace_attempted","created_at");
CREATE INDEX IF NOT EXISTS "app_manual_journal_proposals_workspace_idx" ON "app_manual_journal_proposals" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_support_access_grants_workspace_idx" ON "app_support_access_grants" USING btree ("workspace_id","status");
CREATE INDEX IF NOT EXISTS "app_telephony_calls_lead_idx" ON "app_telephony_calls" USING btree ("workspace_id","lead_id","created_at");
CREATE INDEX IF NOT EXISTS "app_telephony_calls_owner_idx" ON "app_telephony_calls" USING btree ("workspace_id","owner_user_id","created_at");
CREATE INDEX IF NOT EXISTS "app_telephony_connections_workspace_idx" ON "app_telephony_connections" USING btree ("workspace_id");
CREATE UNIQUE INDEX IF NOT EXISTS "app_time_entries_one_active_idx" ON "app_time_entries" USING btree ("workspace_id","user_id") WHERE "app_time_entries"."status" in ('running', 'paused');
CREATE INDEX IF NOT EXISTS "app_time_entries_user_idx" ON "app_time_entries" USING btree ("workspace_id","user_id","started_at");
CREATE INDEX IF NOT EXISTS "app_time_entries_project_idx" ON "app_time_entries" USING btree ("workspace_id","project_id");
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "sequence" integer;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "prev_hash" text;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "event_hash" text;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "actor_role" text;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "correlation_id" text;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "source" text DEFAULT 'human' NOT NULL;
ALTER TABLE "app_audit_logs" ADD COLUMN IF NOT EXISTS "reason" text;
CREATE UNIQUE INDEX IF NOT EXISTS "app_audit_logs_workspace_sequence_unique" ON "app_audit_logs" USING btree ("workspace_id","sequence");
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_audit_logs_source_check') THEN ALTER TABLE "app_audit_logs" ADD CONSTRAINT "app_audit_logs_source_check" CHECK ("source" in ('human', 'automation', 'admin')); END IF; END $$;
ALTER TABLE "app_approval_policies" ADD COLUMN IF NOT EXISTS "currency" text;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_approval_policies_currency_check') THEN ALTER TABLE "app_approval_policies" ADD CONSTRAINT "app_approval_policies_currency_check" CHECK ("currency" is null or "currency" ~ '^[A-Z]{3}$'); END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_approval_policies_limits_currency_check') THEN ALTER TABLE "app_approval_policies" ADD CONSTRAINT "app_approval_policies_limits_currency_check" CHECK (("amount_min" is null and "amount_max" is null) or "currency" is not null) NOT VALID; END IF; END $$;
ALTER TABLE "app_company_loans" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
ALTER TABLE "app_company_loan_applications" ADD COLUMN IF NOT EXISTS "currency" text DEFAULT 'USD' NOT NULL;
ALTER TABLE "app_company_loan_payments" ADD COLUMN IF NOT EXISTS "idempotency_key" text;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_company_loan_payments_idempotency_unique') THEN ALTER TABLE "app_company_loan_payments" ADD CONSTRAINT "app_company_loan_payments_idempotency_unique" UNIQUE ("workspace_id", "idempotency_key"); END IF; END $$;
ALTER TABLE "app_entity_invitations" ADD COLUMN IF NOT EXISTS "message" text;
ALTER TABLE "app_entity_invitations" ADD COLUMN IF NOT EXISTS "responded_at" timestamp with time zone;
ALTER TABLE "app_entity_invitations" ADD COLUMN IF NOT EXISTS "decline_reason" text;
ALTER TABLE "app_entity_invitations" ADD COLUMN IF NOT EXISTS "resend_count" integer DEFAULT 0 NOT NULL;
ALTER TABLE "app_entity_invitations" ADD COLUMN IF NOT EXISTS "last_sent_at" timestamp with time zone;
ALTER TABLE "app_ownership_change_requests" ADD COLUMN IF NOT EXISTS "approval_request_id" uuid;
ALTER TABLE "app_ownership_change_requests" ADD COLUMN IF NOT EXISTS "applied_at" timestamp with time zone;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_entity_invitations_status_check') THEN ALTER TABLE "app_entity_invitations" ADD CONSTRAINT "app_entity_invitations_status_check" CHECK ("status" in ('draft', 'pending', 'accepted', 'declined', 'expired', 'revoked')); END IF; END $$;
DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'app_ownership_change_requests_status_check') THEN ALTER TABLE "app_ownership_change_requests" ADD CONSTRAINT "app_ownership_change_requests_status_check" CHECK ("status" in ('draft', 'pending', 'approved', 'rejected', 'cancelled', 'needs_revision', 'applied')); END IF; END $$;
UPDATE "app_entity_invitations" i SET "status" = 'revoked' WHERE i."status" = 'pending' AND EXISTS (SELECT 1 FROM "app_entity_invitations" n WHERE n."workspace_id" = i."workspace_id" AND lower(n."email") = lower(i."email") AND n."status" = 'pending' AND (n."created_at", n."id") > (i."created_at", i."id"));
CREATE UNIQUE INDEX IF NOT EXISTS "app_entity_invitations_pending_unique" ON "app_entity_invitations" USING btree ("workspace_id",lower("email")) WHERE "status" = 'pending';
-- The audit trail is append-only. Even someone with direct database access through the application's own role
-- cannot change or remove an event: UPDATE, DELETE and TRUNCATE are refused. Idempotent: safe to run again.
-- Applied by `npm run db:init` and by the test harness. On an existing database run it once, after a backup:
--   psql "$DATABASE_URL" -f database/audit_immutability.sql
CREATE OR REPLACE FUNCTION app_audit_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The audit log is append-only: % is not allowed', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_audit_logs_no_change ON app_audit_logs;
CREATE TRIGGER app_audit_logs_no_change BEFORE UPDATE OR DELETE ON app_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_audit_block_change();
DROP TRIGGER IF EXISTS app_audit_logs_no_truncate ON app_audit_logs;
CREATE TRIGGER app_audit_logs_no_truncate BEFORE TRUNCATE ON app_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION app_audit_block_change();

DROP TRIGGER IF EXISTS app_legal_document_audit_logs_no_change ON app_legal_document_audit_logs;
CREATE TRIGGER app_legal_document_audit_logs_no_change BEFORE UPDATE OR DELETE ON app_legal_document_audit_logs
  FOR EACH ROW EXECUTE FUNCTION app_audit_block_change();

-- Double-entry ledger integrity, enforced by the database itself. Idempotent: safe to run again.
-- Applied by `npm run db:init` and by the test harness. On an existing database run it once, after a backup:
--   psql "$DATABASE_URL" -f database/ledger_integrity.sql
--
--  1. A journal entry must have at least two lines, its debits must equal its credits to the cent, every line's account must belong to the
--     same company and be in the entry's currency. Checked when the transaction commits, so all lines can be inserted together.
--  2. Journal entries and lines can never be changed, deleted or truncated. A mistake is corrected by a reversing entry.
CREATE OR REPLACE FUNCTION app_ledger_check_entry() RETURNS trigger AS $$
DECLARE
  eid uuid;
  ecur text;
  ews uuid;
  d numeric;
  c numeric;
  n integer;
  bad integer;
BEGIN
  IF TG_TABLE_NAME = 'app_journal_entries' THEN eid := NEW.id; ELSE eid := NEW.entry_id; END IF;
  SELECT currency, workspace_id INTO ecur, ews FROM app_journal_entries WHERE id = eid;
  SELECT coalesce(sum(debit), 0), coalesce(sum(credit), 0), count(*) INTO d, c, n FROM app_journal_lines WHERE entry_id = eid;
  IF n < 2 THEN
    RAISE EXCEPTION 'A journal entry needs at least two lines' USING ERRCODE = '23514';
  END IF;
  IF d <> c THEN
    RAISE EXCEPTION 'Journal entry is not balanced: debits % and credits % differ', d, c USING ERRCODE = '23514';
  END IF;
  SELECT count(*) INTO bad FROM app_journal_lines l
    LEFT JOIN app_ledger_accounts a ON a.id = l.account_id
    WHERE l.entry_id = eid AND (a.id IS NULL OR a.currency <> ecur OR a.workspace_id <> ews OR l.workspace_id <> ews);
  IF bad > 0 THEN
    RAISE EXCEPTION 'Every line must use an account of the same company and in the entry currency (%)', ecur USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_journal_lines_balanced ON app_journal_lines;
CREATE CONSTRAINT TRIGGER app_journal_lines_balanced AFTER INSERT ON app_journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_ledger_check_entry();
DROP TRIGGER IF EXISTS app_journal_entries_balanced ON app_journal_entries;
CREATE CONSTRAINT TRIGGER app_journal_entries_balanced AFTER INSERT ON app_journal_entries
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION app_ledger_check_entry();

CREATE OR REPLACE FUNCTION app_ledger_block_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'The ledger is append-only: % is not allowed. Correct a mistake with a reversing entry.', TG_OP USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS app_journal_entries_no_change ON app_journal_entries;
CREATE TRIGGER app_journal_entries_no_change BEFORE UPDATE OR DELETE ON app_journal_entries
  FOR EACH ROW EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_lines_no_change ON app_journal_lines;
CREATE TRIGGER app_journal_lines_no_change BEFORE UPDATE OR DELETE ON app_journal_lines
  FOR EACH ROW EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_entries_no_truncate ON app_journal_entries;
CREATE TRIGGER app_journal_entries_no_truncate BEFORE TRUNCATE ON app_journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION app_ledger_block_change();
DROP TRIGGER IF EXISTS app_journal_lines_no_truncate ON app_journal_lines;
CREATE TRIGGER app_journal_lines_no_truncate BEFORE TRUNCATE ON app_journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION app_ledger_block_change();

-- Expense receipts and leave policies (2026-10-20).
CREATE TABLE IF NOT EXISTS "app_expense_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"expense_id" uuid NOT NULL,
	"file_name" text NOT NULL,
	"media_type" text NOT NULL,
	"file_size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_ref" text NOT NULL,
	"uploaded_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_expense_receipts_file_unique" UNIQUE("expense_id","sha256"),
	CONSTRAINT "app_expense_receipts_size_check" CHECK ("app_expense_receipts"."file_size_bytes" > 0)
);

CREATE INDEX IF NOT EXISTS "app_expense_receipts_expense_idx" ON "app_expense_receipts" USING btree ("workspace_id","expense_id");

CREATE TABLE IF NOT EXISTS "app_hr_leave_policies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"leave_type" text NOT NULL,
	"annual_allowance_days" numeric(6, 2),
	"carry_over_max_days" numeric(6, 2) DEFAULT '0' NOT NULL,
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_hr_leave_policies_type_unique" UNIQUE("workspace_id","leave_type"),
	CONSTRAINT "app_hr_leave_policies_type_check" CHECK ("app_hr_leave_policies"."leave_type" IN ('annual', 'sick', 'unpaid', 'other')),
	CONSTRAINT "app_hr_leave_policies_allowance_check" CHECK ("app_hr_leave_policies"."annual_allowance_days" IS NULL OR ("app_hr_leave_policies"."annual_allowance_days" >= 0 AND "app_hr_leave_policies"."annual_allowance_days" <= 366)),
	CONSTRAINT "app_hr_leave_policies_carry_check" CHECK ("app_hr_leave_policies"."carry_over_max_days" >= 0 AND "app_hr_leave_policies"."carry_over_max_days" <= 366)
);


-- Salary advances and payroll deductions (2026-10-20).
CREATE TABLE IF NOT EXISTS "app_hr_advances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"installments" integer NOT NULL,
	"installment_amount" numeric(14, 2) NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending_approval' NOT NULL,
	"approval_request_id" uuid,
	"disbursed_account_id" uuid,
	"disbursed_at" timestamp with time zone,
	"repaid_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_hr_advances_status_check" CHECK ("app_hr_advances"."status" in ('pending_approval', 'approved', 'disbursed', 'repaid', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_hr_advances_amount_check" CHECK ("app_hr_advances"."amount" > 0 AND "app_hr_advances"."installment_amount" > 0),
	CONSTRAINT "app_hr_advances_installments_check" CHECK ("app_hr_advances"."installments" between 1 and 36),
	CONSTRAINT "app_hr_advances_repaid_check" CHECK ("app_hr_advances"."repaid_amount" >= 0 AND "app_hr_advances"."repaid_amount" <= "app_hr_advances"."amount")
);

CREATE TABLE IF NOT EXISTS "app_hr_payroll_deductions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"payroll_run_id" uuid NOT NULL,
	"payroll_item_id" uuid NOT NULL,
	"advance_id" uuid NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_hr_payroll_deductions_run_advance_unique" UNIQUE("payroll_run_id","advance_id"),
	CONSTRAINT "app_hr_payroll_deductions_amount_check" CHECK ("app_hr_payroll_deductions"."amount" > 0)
);

CREATE INDEX IF NOT EXISTS "app_hr_advances_workspace_idx" ON "app_hr_advances" USING btree ("workspace_id","status");
CREATE UNIQUE INDEX IF NOT EXISTS "app_hr_advances_one_open_unique" ON "app_hr_advances" USING btree ("employee_id") WHERE "app_hr_advances"."status" in ('pending_approval', 'approved', 'disbursed');
CREATE INDEX IF NOT EXISTS "app_hr_payroll_deductions_advance_idx" ON "app_hr_payroll_deductions" USING btree ("advance_id");
DO $$ BEGIN
  ALTER TABLE "app_hr_advances" ADD CONSTRAINT "app_hr_advances_workspace_employee_fk" FOREIGN KEY ("employee_id","workspace_id") REFERENCES "public"."app_employees"("id","workspace_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE "app_hr_payroll_items" ADD COLUMN IF NOT EXISTS "deduction_amount" numeric(14, 2) DEFAULT '0' NOT NULL;
DO $$ BEGIN
  ALTER TABLE "app_hr_payroll_items" ADD CONSTRAINT "app_hr_payroll_items_deduction_check" CHECK ("app_hr_payroll_items"."deduction_amount" >= 0 AND "app_hr_payroll_items"."deduction_amount" <= "app_hr_payroll_items"."gross_amount");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Offboarding and advance write-offs (2026-10-20).
CREATE TABLE IF NOT EXISTS "app_hr_offboardings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"last_working_day" date NOT NULL,
	"reason" text NOT NULL,
	"advance_treatment" text DEFAULT 'none' NOT NULL,
	"write_off_reason" text,
	"status" text DEFAULT 'initiated' NOT NULL,
	"initiated_by_user_id" text NOT NULL,
	"completed_by_user_id" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_hr_offboardings_status_check" CHECK ("app_hr_offboardings"."status" in ('initiated', 'completed', 'cancelled')),
	CONSTRAINT "app_hr_offboardings_treatment_check" CHECK ("app_hr_offboardings"."advance_treatment" in ('none', 'settle_in_final_pay', 'write_off'))
);

CREATE INDEX IF NOT EXISTS "app_hr_offboardings_workspace_idx" ON "app_hr_offboardings" USING btree ("workspace_id","status");
CREATE UNIQUE INDEX IF NOT EXISTS "app_hr_offboardings_one_open_unique" ON "app_hr_offboardings" USING btree ("employee_id") WHERE "app_hr_offboardings"."status" = 'initiated';
DO $$ BEGIN
  ALTER TABLE "app_hr_offboardings" ADD CONSTRAINT "app_hr_offboardings_workspace_employee_fk" FOREIGN KEY ("employee_id","workspace_id") REFERENCES "public"."app_employees"("id","workspace_id") ON DELETE cascade ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE "app_hr_advances" ADD COLUMN IF NOT EXISTS "written_off_amount" numeric(14, 2) DEFAULT '0' NOT NULL;
ALTER TABLE "app_hr_advances" DROP CONSTRAINT IF EXISTS "app_hr_advances_status_check";
ALTER TABLE "app_hr_advances" DROP CONSTRAINT IF EXISTS "app_hr_advances_repaid_check";
ALTER TABLE "app_hr_advances" ADD CONSTRAINT "app_hr_advances_status_check" CHECK ("app_hr_advances"."status" in ('pending_approval', 'approved', 'disbursed', 'repaid', 'written_off', 'rejected', 'cancelled', 'needs_revision'));
ALTER TABLE "app_hr_advances" ADD CONSTRAINT "app_hr_advances_repaid_check" CHECK ("app_hr_advances"."repaid_amount" >= 0 AND "app_hr_advances"."written_off_amount" >= 0 AND "app_hr_advances"."repaid_amount" + "app_hr_advances"."written_off_amount" <= "app_hr_advances"."amount");

-- Service catalog, categories and project templates (2026-10-20).
CREATE TABLE IF NOT EXISTS "app_service_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_service_categories_status_check" CHECK ("app_service_categories"."status" in ('active', 'archived'))
);

CREATE TABLE IF NOT EXISTS "app_services" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"category_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"pricing_unit" text DEFAULT 'fixed' NOT NULL,
	"default_price" numeric(14, 2),
	"currency" text,
	"default_duration_days" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_services_status_check" CHECK ("app_services"."status" in ('active', 'archived')),
	CONSTRAINT "app_services_unit_check" CHECK ("app_services"."pricing_unit" in ('fixed', 'hour', 'day', 'item', 'unit')),
	CONSTRAINT "app_services_price_check" CHECK (("app_services"."default_price" is null and "app_services"."currency" is null) or ("app_services"."default_price" >= 0 and "app_services"."currency" ~ '^[A-Z]{3}$')),
	CONSTRAINT "app_services_duration_check" CHECK ("app_services"."default_duration_days" is null or "app_services"."default_duration_days" between 1 and 3650)
);

CREATE TABLE IF NOT EXISTS "app_project_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"service_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"tasks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"deliverables" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_project_templates_status_check" CHECK ("app_project_templates"."status" in ('active', 'archived'))
);

CREATE UNIQUE INDEX IF NOT EXISTS "app_project_templates_name_unique" ON "app_project_templates" USING btree ("workspace_id",lower("name"));
CREATE UNIQUE INDEX IF NOT EXISTS "app_service_categories_name_unique" ON "app_service_categories" USING btree ("workspace_id",lower("name"));
CREATE UNIQUE INDEX IF NOT EXISTS "app_services_name_unique" ON "app_services" USING btree ("workspace_id",lower("name"));
CREATE INDEX IF NOT EXISTS "app_services_category_idx" ON "app_services" USING btree ("workspace_id","category_id");
DO $$ BEGIN
  ALTER TABLE "app_project_templates" ADD CONSTRAINT "app_project_templates_service_fk" FOREIGN KEY ("service_id") REFERENCES "public"."app_services"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "app_services" ADD CONSTRAINT "app_services_category_fk" FOREIGN KEY ("category_id") REFERENCES "public"."app_service_categories"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Payment and bank feeds (2026-10-20).
CREATE TABLE IF NOT EXISTS "app_payment_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"label" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"webhook_token_hash" text,
	"webhook_secret_encrypted" text,
	"default_account_id" uuid,
	"last_event_at" timestamp with time zone,
	"last_error" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_payment_connections_provider_check" CHECK ("app_payment_connections"."provider" in ('stripe', 'airwallex', 'generic_webhook', 'paypal', 'wise', 'mercury', 'payoneer', 'bank', 'manual')),
	CONSTRAINT "app_payment_connections_status_check" CHECK ("app_payment_connections"."status" in ('active', 'disabled'))
);

CREATE TABLE IF NOT EXISTS "app_payment_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"connection_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"direction" text NOT NULL,
	"kind" text DEFAULT 'payment' NOT NULL,
	"amount" numeric(16, 2) NOT NULL,
	"fee_amount" numeric(16, 2) DEFAULT '0' NOT NULL,
	"currency" text NOT NULL,
	"status" text DEFAULT 'succeeded' NOT NULL,
	"method" text,
	"counterparty_name" text,
	"reference" text,
	"description" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL,
	"import_batch_id" text,
	"raw_hash" text,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"match_state" text DEFAULT 'unmatched' NOT NULL,
	"invoice_id" uuid,
	"payment_request_id" uuid,
	"account_id" uuid,
	"journal_entry_id" uuid,
	"handled_by_user_id" text,
	"handled_at" timestamp with time zone,
	"handling_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_payment_movements_external_unique" UNIQUE("connection_id","external_id"),
	CONSTRAINT "app_payment_movements_direction_check" CHECK ("app_payment_movements"."direction" in ('in', 'out')),
	CONSTRAINT "app_payment_movements_kind_check" CHECK ("app_payment_movements"."kind" in ('payment', 'refund', 'payout', 'transfer', 'fee', 'adjustment')),
	CONSTRAINT "app_payment_movements_status_check" CHECK ("app_payment_movements"."status" in ('pending', 'succeeded', 'failed', 'refunded')),
	CONSTRAINT "app_payment_movements_match_check" CHECK ("app_payment_movements"."match_state" in ('unmatched', 'matched', 'ignored')),
	CONSTRAINT "app_payment_movements_source_check" CHECK ("app_payment_movements"."source" in ('webhook', 'import', 'manual')),
	CONSTRAINT "app_payment_movements_amount_check" CHECK ("app_payment_movements"."amount" > 0 and "app_payment_movements"."fee_amount" >= 0),
	CONSTRAINT "app_payment_movements_currency_check" CHECK ("app_payment_movements"."currency" ~ '^[A-Z]{3}$')
);

CREATE UNIQUE INDEX IF NOT EXISTS "app_payment_connections_token_unique" ON "app_payment_connections" USING btree ("webhook_token_hash") WHERE "app_payment_connections"."webhook_token_hash" is not null;
CREATE INDEX IF NOT EXISTS "app_payment_connections_workspace_idx" ON "app_payment_connections" USING btree ("workspace_id");
CREATE INDEX IF NOT EXISTS "app_payment_movements_workspace_idx" ON "app_payment_movements" USING btree ("workspace_id","match_state","occurred_at");

-- Companies describe their own line of business; each company chooses the file types it accepts (2026-10-20).
ALTER TABLE "app_workspaces" ADD COLUMN IF NOT EXISTS "industry_label" text;
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "allowed_file_extensions" jsonb;

-- Project RFIs: formal questions between the client and the company, with a responder and a due date (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_project_rfis" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"direction" text NOT NULL,
	"subject" text NOT NULL,
	"question" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"due_date" date,
	"assignee_user_id" text,
	"raised_by_user_id" text NOT NULL,
	"response" text,
	"responded_by_user_id" text,
	"responded_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_project_rfis_direction_check" CHECK ("direction" IN ('from_client', 'to_client')),
	CONSTRAINT "app_project_rfis_status_check" CHECK ("status" IN ('open', 'answered', 'closed')),
	CONSTRAINT "app_project_rfis_project_fk" FOREIGN KEY ("project_id") REFERENCES "app_projects"("id") ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS "app_project_rfis_project_idx" ON "app_project_rfis" USING btree ("workspace_id","project_id");
CREATE UNIQUE INDEX IF NOT EXISTS "app_project_rfis_number_unique" ON "app_project_rfis" USING btree ("project_id","number");

-- Contracts: an agreement with a client, with terms, value, dates and status (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"client_id" uuid,
	"project_id" uuid,
	"contract_number" text,
	"title" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"value" numeric(14, 2) DEFAULT '0' NOT NULL,
	"currency" text DEFAULT 'USD' NOT NULL,
	"start_date" date,
	"end_date" date,
	"terms" text,
	"signed_at" timestamp with time zone,
	"signed_by_name" text,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_contracts_status_check" CHECK ("status" IN ('draft', 'sent', 'signed', 'active', 'completed', 'terminated')),
	CONSTRAINT "app_contracts_value_check" CHECK ("value" >= 0),
	CONSTRAINT "app_contracts_dates_check" CHECK ("end_date" IS NULL OR "start_date" IS NULL OR "end_date" >= "start_date")
);
CREATE INDEX IF NOT EXISTS "app_contracts_workspace_idx" ON "app_contracts" USING btree ("workspace_id","status");

-- Each company's own words for project, deliverable, client, RFI and contract (2026-10-21).
ALTER TABLE "app_project_settings" ADD COLUMN IF NOT EXISTS "terminology" jsonb;

-- Emergency (reserve) fund: the ring-fenced account, targets in months of running cost, and approved drawdowns (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_reserve_funds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"target_months" numeric(5, 1) DEFAULT '6' NOT NULL,
	"minimum_months" numeric(5, 1) DEFAULT '3' NOT NULL,
	"monthly_cost_override" numeric(14, 2),
	"updated_by_user_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_reserve_funds_workspace_unique" UNIQUE("workspace_id"),
	CONSTRAINT "app_reserve_funds_months_check" CHECK ("target_months" > 0 AND "minimum_months" > 0 AND "minimum_months" <= "target_months")
);
CREATE TABLE IF NOT EXISTS "app_reserve_drawdowns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"requested_by_user_id" text NOT NULL,
	"from_account_id" uuid NOT NULL,
	"to_account_id" uuid NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"currency" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"approval_request_id" uuid,
	"journal_entry_id" uuid,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_reserve_drawdowns_status_check" CHECK ("status" IN ('pending', 'completed', 'rejected', 'cancelled', 'needs_revision')),
	CONSTRAINT "app_reserve_drawdowns_amount_check" CHECK ("amount" > 0)
);
CREATE INDEX IF NOT EXISTS "app_reserve_drawdowns_workspace_idx" ON "app_reserve_drawdowns" USING btree ("workspace_id","status");

-- A quotation line can name the catalog service it was priced from (2026-10-21).
ALTER TABLE "app_sales_quote_items" ADD COLUMN IF NOT EXISTS "service_id" uuid;

-- The phone and tablet app: devices and their sessions (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_mobile_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"install_id" text NOT NULL,
	"name" text NOT NULL,
	"platform" text NOT NULL,
	"os_version" text,
	"app_version" text,
	"push_token" text,
	"push_provider" text,
	"integrity" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"last_seen_at" timestamp with time zone,
	"last_ip" text,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_mobile_devices_user_install_unique" UNIQUE("user_id","install_id"),
	CONSTRAINT "app_mobile_devices_platform_check" CHECK ("platform" IN ('ios', 'android'))
);
CREATE TABLE IF NOT EXISTS "app_mobile_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"access_token_hash" text NOT NULL,
	"access_expires_at" timestamp with time zone NOT NULL,
	"refresh_token_hash" text NOT NULL,
	"refresh_expires_at" timestamp with time zone NOT NULL,
	"previous_refresh_hash" text,
	"absolute_expires_at" timestamp with time zone NOT NULL,
	"step_up_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_mobile_sessions_access_unique" UNIQUE("access_token_hash"),
	CONSTRAINT "app_mobile_sessions_refresh_unique" UNIQUE("refresh_token_hash"),
	CONSTRAINT "app_mobile_sessions_device_fk" FOREIGN KEY ("device_id") REFERENCES "app_mobile_devices"("id") ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS "app_mobile_sessions_device_idx" ON "app_mobile_sessions" USING btree ("device_id");

-- Connected Google and Microsoft accounts (email and files) and the one-time sign-in states used to connect them (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_connected_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_email" text NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"scopes" text NOT NULL,
	"access_token_enc" text,
	"refresh_token_enc" text,
	"access_expires_at" timestamp with time zone,
	"status" text DEFAULT 'active' NOT NULL,
	"last_error" text,
	"last_used_at" timestamp with time zone,
	"disconnected_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_connected_accounts_unique" UNIQUE("workspace_id","user_id","provider","account_email"),
	CONSTRAINT "app_connected_accounts_provider_check" CHECK ("provider" IN ('google', 'microsoft')),
	CONSTRAINT "app_connected_accounts_status_check" CHECK ("status" IN ('active', 'needs_reconnect', 'disconnected'))
);
CREATE INDEX IF NOT EXISTS "app_connected_accounts_user_idx" ON "app_connected_accounts" USING btree ("workspace_id","user_id");
CREATE TABLE IF NOT EXISTS "app_oauth_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"state_hash" text NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"features" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"code_verifier_enc" text NOT NULL,
	"app_redirect" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_oauth_states_state_unique" UNIQUE("state_hash")
);

-- Live bank links through an open-banking provider (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_bank_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"provider" text DEFAULT 'plaid' NOT NULL,
	"connection_id" uuid,
	"institution_name" text,
	"link_token_enc" text,
	"access_token_enc" text,
	"item_id" text,
	"cursor" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_sync_at" timestamp with time zone,
	"last_error" text,
	"last_added" integer,
	"created_by_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_bank_links_provider_check" CHECK ("provider" IN ('plaid')),
	CONSTRAINT "app_bank_links_status_check" CHECK ("status" IN ('pending', 'active', 'needs_reconnect', 'disconnected'))
);
CREATE INDEX IF NOT EXISTS "app_bank_links_workspace_idx" ON "app_bank_links" USING btree ("workspace_id","status");

-- Each person's choices about which notices they get, and how (2026-10-21).
CREATE TABLE IF NOT EXISTS "app_notification_preferences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"category" text NOT NULL,
	"in_app" boolean DEFAULT true NOT NULL,
	"push" boolean DEFAULT true NOT NULL,
	"email" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_notification_preferences_unique" UNIQUE("workspace_id","user_id","category")
);

COMMIT;
