-- Adds the company valuations table (what the owners say the company is worth, kept as a history). Idempotent: safe to run again.
-- On an existing database, after a backup:  psql "$DATABASE_URL" -f database/entity_valuations_upgrade.sql
CREATE TABLE IF NOT EXISTS app_entity_valuations (
	id uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	workspace_id uuid NOT NULL,
	amount numeric(18, 2) NOT NULL,
	currency text NOT NULL,
	as_of date NOT NULL,
	method text DEFAULT 'owner_estimate' NOT NULL,
	note text,
	recorded_by_user_id text NOT NULL,
	created_at timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT app_entity_valuations_amount_check CHECK (amount >= 0),
	CONSTRAINT app_entity_valuations_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
	CONSTRAINT app_entity_valuations_method_check CHECK (method in ('owner_estimate', 'independent_appraisal', 'investment_round', 'formula', 'book_value'))
);
CREATE INDEX IF NOT EXISTS app_entity_valuations_workspace_idx ON app_entity_valuations USING btree (workspace_id, as_of);
