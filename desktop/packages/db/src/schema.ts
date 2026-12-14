import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

export const projects = sqliteTable("projects", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  rootPath: text("root_path").notNull(),
  trustState: text("trust_state").notNull(),
  trustedAt: text("trusted_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  uniqueIndex("projects_root_path_unique").on(table.rootPath),
]);

export const tasks = sqliteTable("tasks", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, {
    onDelete: "cascade",
  }),
  title: text("title").notNull(),
  prompt: text("prompt").notNull(),
  acceptanceCriteriaJson: text("acceptance_criteria_json").notNull(),
  status: text("status").notNull(),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
}, (table) => [
  index("tasks_project_id_idx").on(table.projectId),
]);

export const agentRuns = sqliteTable("agent_runs", {
  id: text("id").primaryKey(),
  taskId: text("task_id").notNull().references(() => tasks.id, {
    onDelete: "cascade",
  }),
  providerId: text("provider_id").notNull(),
  billingMode: text("billing_mode").notNull(),
  permissionProfile: text("permission_profile").notNull(),
  status: text("status").notNull(),
  providerSessionId: text("provider_session_id"),
  startedAt: text("started_at"),
  completedAt: text("completed_at"),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("agent_runs_task_id_idx").on(table.taskId),
]);

export const runEvents = sqliteTable("run_events", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull().references(() => agentRuns.id, {
    onDelete: "cascade",
  }),
  sequence: integer("sequence").notNull(),
  type: text("type").notNull(),
  payloadJson: text("payload_json").notNull(),
  timestamp: text("timestamp").notNull(),
}, (table) => [
  uniqueIndex("run_events_run_sequence_unique").on(table.runId, table.sequence),
  index("run_events_run_id_idx").on(table.runId),
]);

export const approvalRequests = sqliteTable("approval_requests", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull().references(() => agentRuns.id, {
    onDelete: "cascade",
  }),
  proposalId: text("proposal_id").notNull(),
  proposalJson: text("proposal_json").notNull(),
  status: text("status").notNull(),
  reviewerId: text("reviewer_id"),
  reviewReason: text("review_reason"),
  requestedAt: text("requested_at").notNull(),
  reviewedAt: text("reviewed_at"),
}, (table) => [
  uniqueIndex("approval_requests_proposal_id_unique").on(table.proposalId),
  index("approval_requests_run_id_idx").on(table.runId),
]);

export const auditRecords = sqliteTable("audit_records", {
  id: text("id").primaryKey(),
  type: text("type").notNull(),
  proposalId: text("proposal_id"),
  actorId: text("actor_id").notNull(),
  metadataJson: text("metadata_json").notNull(),
  previousHash: text("previous_hash"),
  recordHash: text("record_hash").notNull(),
  timestamp: text("timestamp").notNull(),
}, (table) => [
  index("audit_records_proposal_id_idx").on(table.proposalId),
  uniqueIndex("audit_records_hash_unique").on(table.recordHash),
]);

export const providerInstallations = sqliteTable("provider_installations", {
  providerId: text("provider_id").primaryKey(),
  executablePath: text("executable_path"),
  version: text("version"),
  health: text("health").notNull(),
  structuredMode: text("structured_mode").notNull(),
  nativeMode: text("native_mode").notNull(),
  lastProbedAt: text("last_probed_at").notNull(),
  detail: text("detail").notNull(),
});

export const workspaceLeases = sqliteTable("workspace_leases", {
  id: text("id").primaryKey(),
  projectId: text("project_id").notNull().references(() => projects.id, {
    onDelete: "cascade",
  }),
  runId: text("run_id").notNull().references(() => agentRuns.id, {
    onDelete: "cascade",
  }),
  mode: text("mode").notNull(),
  workspacePath: text("workspace_path").notNull(),
  acquiredAt: text("acquired_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  releasedAt: text("released_at"),
}, (table) => [
  index("workspace_leases_project_id_idx").on(table.projectId),
  index("workspace_leases_run_id_idx").on(table.runId),
]);

export const artifacts = sqliteTable("artifacts", {
  id: text("id").primaryKey(),
  runId: text("run_id").notNull().references(() => agentRuns.id, {
    onDelete: "cascade",
  }),
  kind: text("kind").notNull(),
  relativePath: text("relative_path").notNull(),
  sha256: text("sha256").notNull(),
  sizeBytes: integer("size_bytes").notNull(),
  createdAt: text("created_at").notNull(),
}, (table) => [
  index("artifacts_run_id_idx").on(table.runId),
]);
