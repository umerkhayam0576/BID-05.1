-- Workspace configuration and HR-09 through HR-11 records.
ALTER TABLE app_workspaces
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE TABLE IF NOT EXISTS app_hr_people_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  employee_id uuid,
  parent_id uuid,
  record_type text NOT NULL,
  title text NOT NULL,
  status text NOT NULL,
  due_date date,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_user_id text NOT NULL,
  updated_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_hr_people_records_id_workspace_unique UNIQUE (id, workspace_id),
  CONSTRAINT app_hr_people_records_workspace_employee_fk
    FOREIGN KEY (employee_id, workspace_id)
    REFERENCES app_employees (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT app_hr_people_records_type_check
    CHECK (record_type IN ('requisition', 'candidate', 'onboarding_task', 'probation', 'performance_review', 'training', 'certification', 'employment_document', 'equipment', 'hr_case')),
  CONSTRAINT app_hr_people_records_title_check
    CHECK (length(trim(title)) BETWEEN 1 AND 160),
  CONSTRAINT app_hr_people_records_status_check
    CHECK (status IN ('open', 'on_hold', 'filled', 'cancelled', 'applied', 'screening', 'interview', 'offer', 'hired', 'rejected', 'pending', 'in_progress', 'completed', 'waived', 'scheduled', 'passed', 'extended', 'failed', 'draft', 'planned', 'active', 'expired', 'revoked', 'current', 'archived', 'assigned', 'returned', 'lost', 'investigating', 'resolved', 'closed'))
);

CREATE INDEX IF NOT EXISTS app_hr_people_records_workspace_type_idx
  ON app_hr_people_records (workspace_id, record_type, created_at);
CREATE INDEX IF NOT EXISTS app_hr_people_records_employee_idx
  ON app_hr_people_records (employee_id, created_at);

CREATE TABLE IF NOT EXISTS app_hr_people_record_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  record_id uuid NOT NULL,
  version_number integer NOT NULL,
  file_path text NOT NULL,
  file_name text NOT NULL,
  mime_type text NOT NULL,
  file_size integer NOT NULL,
  sha256 text NOT NULL,
  uploaded_by_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT app_hr_people_record_files_workspace_record_fk
    FOREIGN KEY (record_id, workspace_id)
    REFERENCES app_hr_people_records (id, workspace_id) ON DELETE CASCADE,
  CONSTRAINT app_hr_people_record_files_record_version_unique UNIQUE (record_id, version_number),
  CONSTRAINT app_hr_people_record_files_size_check CHECK (file_size > 0)
);

CREATE INDEX IF NOT EXISTS app_hr_people_record_files_record_idx
  ON app_hr_people_record_files (record_id, created_at);
