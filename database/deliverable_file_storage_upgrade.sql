-- Apply to an existing BidExact database after taking a backup.
-- New databases receive these fields from database/schema.sql.
ALTER TABLE app_project_deliverables
  ADD COLUMN IF NOT EXISTS client_visible_version integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS accepted_version integer;

ALTER TABLE app_deliverable_versions
  ADD COLUMN IF NOT EXISTS sha256 text,
  ADD COLUMN IF NOT EXISTS media_type text;

-- Preserve the version currently handed to clients before introducing the explicit pointer.
UPDATE app_project_deliverables
SET client_visible_version = current_version
WHERE status IN ('submitted', 'revision_requested', 'accepted', 'archived')
  AND current_version > 0
  AND client_visible_version = 0;

UPDATE app_project_deliverables
SET accepted_version = client_visible_version
WHERE status IN ('accepted', 'archived')
  AND client_visible_version > 0
  AND accepted_version IS NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'app_project_deliverables'::regclass
      AND conname = 'app_project_deliverables_client_version_check'
  ) THEN
    ALTER TABLE app_project_deliverables
      ADD CONSTRAINT app_project_deliverables_client_version_check
      CHECK (client_visible_version <= current_version AND (accepted_version IS NULL OR accepted_version <= client_visible_version));
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'app_deliverable_versions'::regclass
      AND conname = 'app_deliverable_versions_sha256_check'
  ) THEN
    ALTER TABLE app_deliverable_versions
      ADD CONSTRAINT app_deliverable_versions_sha256_check
      CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'app_deliverable_versions'::regclass
      AND conname = 'app_deliverable_versions_file_size_check'
  ) THEN
    ALTER TABLE app_deliverable_versions
      ADD CONSTRAINT app_deliverable_versions_file_size_check
      CHECK (file_size_bytes IS NULL OR file_size_bytes >= 0);
  END IF;
END
$$;
