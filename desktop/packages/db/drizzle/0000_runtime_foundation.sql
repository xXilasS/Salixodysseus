CREATE TABLE projects (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  trust_state TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE tasks (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  acceptance_criteria_json TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX tasks_project_id_idx ON tasks(project_id);

CREATE TABLE agent_runs (
  id TEXT PRIMARY KEY NOT NULL,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  provider_id TEXT NOT NULL,
  billing_mode TEXT NOT NULL,
  permission_profile TEXT NOT NULL,
  status TEXT NOT NULL,
  provider_session_id TEXT,
  started_at TEXT,
  completed_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX agent_runs_task_id_idx ON agent_runs(task_id);

CREATE TABLE run_events (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  sequence INTEGER NOT NULL,
  type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  timestamp TEXT NOT NULL,
  UNIQUE(run_id, sequence)
);
CREATE INDEX run_events_run_id_idx ON run_events(run_id);

CREATE TABLE approval_requests (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  proposal_id TEXT NOT NULL UNIQUE,
  proposal_json TEXT NOT NULL,
  status TEXT NOT NULL,
  reviewer_id TEXT,
  review_reason TEXT,
  requested_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE INDEX approval_requests_run_id_idx ON approval_requests(run_id);

CREATE TABLE audit_records (
  id TEXT PRIMARY KEY NOT NULL,
  type TEXT NOT NULL,
  proposal_id TEXT,
  actor_id TEXT NOT NULL,
  metadata_json TEXT NOT NULL,
  previous_hash TEXT,
  record_hash TEXT NOT NULL UNIQUE,
  timestamp TEXT NOT NULL
);
CREATE INDEX audit_records_proposal_id_idx ON audit_records(proposal_id);

CREATE TABLE provider_installations (
  provider_id TEXT PRIMARY KEY NOT NULL,
  executable_path TEXT,
  version TEXT,
  health TEXT NOT NULL,
  structured_mode TEXT NOT NULL,
  native_mode TEXT NOT NULL,
  last_probed_at TEXT NOT NULL,
  detail TEXT NOT NULL
);

CREATE TABLE workspace_leases (
  id TEXT PRIMARY KEY NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  mode TEXT NOT NULL,
  workspace_path TEXT NOT NULL,
  acquired_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  released_at TEXT
);
CREATE INDEX workspace_leases_project_id_idx ON workspace_leases(project_id);
CREATE INDEX workspace_leases_run_id_idx ON workspace_leases(run_id);

CREATE TABLE artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX artifacts_run_id_idx ON artifacts(run_id);
