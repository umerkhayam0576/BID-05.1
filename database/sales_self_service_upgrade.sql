-- Sales people can request leave and clock in like everyone else: adds the four self-service permissions to the Sales role of every company
-- that already exists (new companies get them when they are created). Safe to run more than once.
INSERT INTO app_role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM app_roles r
JOIN app_permissions p ON p.code IN ('hr.attendance.self_view', 'hr.attendance.self_manage', 'hr.leave.self_view', 'hr.leave.self_manage')
WHERE r.code = 'SALES' AND r.is_system_role = true
ON CONFLICT DO NOTHING;
