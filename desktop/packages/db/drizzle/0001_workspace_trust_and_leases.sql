ALTER TABLE projects ADD COLUMN trusted_at TEXT;

CREATE UNIQUE INDEX workspace_leases_one_active_exclusive
ON workspace_leases(project_id)
WHERE released_at IS NULL AND mode = 'exclusive';
