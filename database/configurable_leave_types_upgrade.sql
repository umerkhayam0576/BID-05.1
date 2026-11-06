ALTER TABLE app_hr_leave_requests
  DROP CONSTRAINT IF EXISTS app_hr_leave_requests_type_check;

ALTER TABLE app_hr_leave_policies
  DROP CONSTRAINT IF EXISTS app_hr_leave_policies_type_check;
