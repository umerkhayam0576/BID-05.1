-- Usage and limits: a storage limit per plan (megabytes; empty = the server default). Safe to run more than once.
ALTER TABLE app_platform_plans ADD COLUMN IF NOT EXISTS storage_limit_mb integer;
ALTER TABLE app_platform_plans DROP CONSTRAINT IF EXISTS app_platform_plans_storage_check;
ALTER TABLE app_platform_plans ADD CONSTRAINT app_platform_plans_storage_check CHECK (storage_limit_mb IS NULL OR storage_limit_mb > 0);
