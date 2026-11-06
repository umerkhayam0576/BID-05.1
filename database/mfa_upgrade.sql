-- Two-step sign-in (authenticator app codes and one-time recovery codes).
CREATE TABLE IF NOT EXISTS app_user_mfa (
  user_id uuid PRIMARY KEY,
  secret_enc text NOT NULL,
  enabled_at timestamptz,
  last_used_step integer NOT NULL DEFAULT 0,
  failed_attempts integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS app_user_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS app_user_recovery_codes_user_idx ON app_user_recovery_codes (user_id);

CREATE TABLE IF NOT EXISTS app_mfa_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  token_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_mfa_challenges_token_hash_unique UNIQUE (token_hash)
);
