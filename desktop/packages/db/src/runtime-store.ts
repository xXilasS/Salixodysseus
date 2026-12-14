import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import {
  auditRecordSchema,
  normalizedRunEventSchema,
  persistedRunSnapshotSchema,
  proposedActionSchema,
  workspaceDescriptorSchema,
  type AuditRecord,
  type NormalizedRunEvent,
  type PersistedRunSnapshot,
  type ProviderId,
  type ProviderProbe,
  type ProposedAction,
  type StartRunRequest,
  type WorkspaceDescriptor,
  type WorkspaceTrustState,
} from "@odysseus/runtime-protocol";

import { SqliteAuditSink } from "./sqlite-audit-sink.js";

interface ProjectRow {
  id: string;
  name: string;
  root_path: string;
  trust_state: string;
  trusted_at: string | null;
}

interface RunSnapshotRow {
  run_id: string;
  task_id: string;
  project_id: string;
  title: string;
  prompt: string;
  provider_id: string;
  billing_mode: string;
  permission_profile: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

interface RunEventRow {
  id: string;
  sequence: number;
  type: string;
  payload_json: string;
  timestamp: string;
}

interface ApprovalRow {
  proposal_json: string;
  status: string;
  reviewer_id: string | null;
  review_reason: string | null;
  requested_at: string;
  reviewed_at: string | null;
}

export class WorkspaceLeaseConflictError extends Error {
  constructor() {
    super("This workspace already has an active exclusive run lease.");
    this.name = "WorkspaceLeaseConflictError";
  }
}

export class RuntimeStore {
  readonly audit: SqliteAuditSink;

  constructor(private readonly sqlite: DatabaseSync) {
    this.audit = new SqliteAuditSink(sqlite);
  }

  getWorkspace(projectId: string): WorkspaceDescriptor | null {
    const row = this.sqlite
      .prepare(
        "SELECT id, name, root_path, trust_state, trusted_at FROM projects WHERE id = ?",
      )
      .get(projectId) as ProjectRow | undefined;
    return row ? this.toWorkspace(row) : null;
  }

  getWorkspaceByPath(canonicalPath: string): WorkspaceDescriptor | null {
    const row = this.sqlite
      .prepare(
        "SELECT id, name, root_path, trust_state, trusted_at FROM projects WHERE root_path = ?",
      )
      .get(canonicalPath) as ProjectRow | undefined;
    return row ? this.toWorkspace(row) : null;
  }

  listWorkspaces(): WorkspaceDescriptor[] {
    const rows = this.sqlite
      .prepare(
        "SELECT id, name, root_path, trust_state, trusted_at FROM projects ORDER BY updated_at DESC",
      )
      .all() as unknown as ProjectRow[];
    return rows.map((row) => this.toWorkspace(row));
  }

  getConfiguredProviderExecutable(providerId: ProviderId): string | null {
    const row = this.sqlite
      .prepare(
        "SELECT executable_path FROM provider_installations WHERE provider_id = ?",
      )
      .get(providerId) as { executable_path: string | null } | undefined;
    return row?.executable_path ?? null;
  }

  saveProviderInstallation(probe: ProviderProbe): void {
    this.sqlite
      .prepare(
        "INSERT INTO provider_installations " +
          "(provider_id, executable_path, version, health, structured_mode, native_mode, last_probed_at, detail) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(provider_id) DO UPDATE SET " +
          "executable_path = excluded.executable_path, version = excluded.version, " +
          "health = excluded.health, structured_mode = excluded.structured_mode, " +
          "native_mode = excluded.native_mode, last_probed_at = excluded.last_probed_at, " +
          "detail = excluded.detail",
      )
      .run(
        probe.providerId,
        probe.executablePath,
        probe.version,
        probe.healthy ? "healthy" : "unhealthy",
        probe.structuredMode,
        probe.nativeMode,
        new Date().toISOString(),
        probe.detail,
      );
  }

  clearProviderInstallation(providerId: ProviderId): void {
    this.sqlite
      .prepare("DELETE FROM provider_installations WHERE provider_id = ?")
      .run(providerId);
  }

  listRecentRuns(projectId?: string, limit = 20): PersistedRunSnapshot[] {
    const boundedLimit = Math.max(1, Math.min(100, Math.trunc(limit)));
    const rows = this.sqlite
      .prepare(
        "SELECT ar.id AS run_id, ar.task_id, t.project_id, t.title, t.prompt, " +
          "ar.provider_id, ar.billing_mode, ar.permission_profile, ar.status, " +
          "ar.started_at, ar.completed_at, ar.created_at " +
          "FROM agent_runs ar JOIN tasks t ON t.id = ar.task_id " +
          "WHERE (? IS NULL OR t.project_id = ?) " +
          "ORDER BY ar.created_at DESC LIMIT ?",
      )
      .all(projectId ?? null, projectId ?? null, boundedLimit) as unknown as RunSnapshotRow[];

    const eventQuery = this.sqlite.prepare(
      "SELECT id, sequence, type, payload_json, timestamp FROM run_events " +
        "WHERE run_id = ? ORDER BY sequence ASC",
    );
    const approvalQuery = this.sqlite.prepare(
      "SELECT proposal_json, status, reviewer_id, review_reason, requested_at, reviewed_at " +
        "FROM approval_requests WHERE run_id = ? ORDER BY requested_at DESC LIMIT 1",
    );

    return rows.map((row) => {
      const events = (eventQuery.all(row.run_id) as unknown as RunEventRow[]).map(
        (event) =>
          normalizedRunEventSchema.parse({
            id: event.id,
            runId: row.run_id,
            taskId: row.task_id,
            providerId: row.provider_id,
            sequence: event.sequence,
            type: event.type,
            timestamp: event.timestamp,
            payload: JSON.parse(event.payload_json) as unknown,
          }),
      );
      const approvalRow = approvalQuery.get(row.run_id) as
        | ApprovalRow
        | undefined;
      const approval = approvalRow
        ? {
            proposal: proposedActionSchema.parse(
              JSON.parse(approvalRow.proposal_json) as unknown,
            ),
            status: approvalRow.status,
            reviewerId: approvalRow.reviewer_id,
            reviewReason: approvalRow.review_reason,
            requestedAt: approvalRow.requested_at,
            reviewedAt: approvalRow.reviewed_at,
          }
        : null;

      return persistedRunSnapshotSchema.parse({
        runId: row.run_id,
        taskId: row.task_id,
        projectId: row.project_id,
        title: row.title,
        prompt: row.prompt,
        providerId: row.provider_id,
        billingMode: row.billing_mode,
        permissionProfile: row.permission_profile,
        status: row.status,
        startedAt: row.started_at,
        completedAt: row.completed_at,
        createdAt: row.created_at,
        events,
        approval,
      });
    });
  }

  async trustWorkspace(input: {
    canonicalPath: string;
    name: string;
    trustState: Exclude<WorkspaceTrustState, "untrusted">;
    actorId: string;
  }): Promise<WorkspaceDescriptor> {
    const now = new Date().toISOString();
    const existing = this.getWorkspaceByPath(input.canonicalPath);
    if (existing?.projectId && existing.trustState !== input.trustState) {
      const active = this.sqlite
        .prepare(
          "SELECT 1 AS found FROM workspace_leases " +
            "WHERE project_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
        )
        .get(existing.projectId, now);
      if (active) {
        throw new WorkspaceLeaseConflictError();
      }
    }
    const projectId = existing?.projectId ?? randomUUID();
    this.sqlite
      .prepare(
        "INSERT INTO projects " +
          "(id, name, root_path, trust_state, trusted_at, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(root_path) DO UPDATE SET " +
          "name = excluded.name, trust_state = excluded.trust_state, " +
          "trusted_at = excluded.trusted_at, updated_at = excluded.updated_at",
      )
      .run(
        projectId,
        input.name,
        input.canonicalPath,
        input.trustState,
        now,
        now,
        now,
      );
    await this.appendWorkspaceAudit("workspace.trusted", input.actorId, {
      projectId,
      canonicalPath: input.canonicalPath,
      trustState: input.trustState,
    });
    const workspace = this.getWorkspace(projectId);
    if (!workspace) {
      throw new Error("Trusted workspace could not be reloaded.");
    }
    return workspace;
  }

  async revokeWorkspaceTrust(
    projectId: string,
    actorId: string,
  ): Promise<WorkspaceDescriptor> {
    const active = this.sqlite
      .prepare(
        "SELECT 1 AS found FROM workspace_leases " +
          "WHERE project_id = ? AND released_at IS NULL AND expires_at > ? LIMIT 1",
      )
      .get(projectId, new Date().toISOString());
    if (active) {
      throw new WorkspaceLeaseConflictError();
    }
    const now = new Date().toISOString();
    const update = this.sqlite
      .prepare(
        "UPDATE projects SET trust_state = 'untrusted', trusted_at = NULL, updated_at = ? WHERE id = ?",
      )
      .run(now, projectId);
    if (update.changes === 0) {
      throw new Error("Workspace was not found.");
    }
    await this.appendWorkspaceAudit("workspace.trust_revoked", actorId, {
      projectId,
    });
    const workspace = this.getWorkspace(projectId);
    if (!workspace) {
      throw new Error("Revoked workspace could not be reloaded.");
    }
    return workspace;
  }

  async createRunWithExclusiveLease(
    request: StartRunRequest,
    leaseTtlMs = 15 * 60 * 1_000,
  ): Promise<string> {
    const workspace = this.getWorkspace(request.task.projectId);
    if (!workspace || workspace.trustState !== "trusted_write") {
      throw new Error("The workspace is not trusted for command execution.");
    }
    if (workspace.canonicalPath !== request.cwd) {
      throw new Error("The run working directory does not match the trusted root.");
    }

    const leaseId = randomUUID();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + leaseTtlMs).toISOString();
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.sqlite
        .prepare(
          "UPDATE workspace_leases SET released_at = ? " +
            "WHERE released_at IS NULL AND expires_at <= ?",
        )
        .run(now, now);
      this.sqlite
        .prepare(
          "INSERT INTO tasks " +
            "(id, project_id, title, prompt, acceptance_criteria_json, status, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          request.task.id,
          request.task.projectId,
          request.task.title,
          request.task.prompt,
          JSON.stringify(request.task.acceptanceCriteria),
          "running",
          request.task.createdAt,
          now,
        );
      this.sqlite
        .prepare(
          "INSERT INTO agent_runs " +
            "(id, task_id, provider_id, billing_mode, permission_profile, status, started_at, created_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          request.runId,
          request.task.id,
          request.providerId,
          request.billingMode,
          request.permissionProfile,
          "running",
          now,
          now,
        );
      this.sqlite
        .prepare(
          "INSERT INTO workspace_leases " +
            "(id, project_id, run_id, mode, workspace_path, acquired_at, expires_at) " +
            "VALUES (?, ?, ?, 'exclusive', ?, ?, ?)",
        )
        .run(
          leaseId,
          request.task.projectId,
          request.runId,
          workspace.canonicalPath,
          now,
          expiresAt,
        );
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      if (
        error instanceof Error &&
        (error.message.includes("workspace_leases_one_active_exclusive") ||
          error.message.includes("UNIQUE constraint failed: workspace_leases.project_id"))
      ) {
        throw new WorkspaceLeaseConflictError();
      }
      throw error;
    }
    await this.appendWorkspaceAudit("workspace.lease_acquired", "runtime", {
      projectId: request.task.projectId,
      runId: request.runId,
      leaseId,
      expiresAt,
    });
    return leaseId;
  }

  async renewRunLease(
    runId: string,
    leaseTtlMs = 15 * 60 * 1_000,
  ): Promise<string> {
    const run = this.sqlite
      .prepare(
        "SELECT t.project_id, p.root_path, p.trust_state, ar.status " +
          "FROM agent_runs ar JOIN tasks t ON t.id = ar.task_id " +
          "JOIN projects p ON p.id = t.project_id WHERE ar.id = ?",
      )
      .get(runId) as
      | {
          project_id: string;
          root_path: string;
          trust_state: string;
          status: string;
        }
      | undefined;
    if (!run || run.status !== "awaiting_approval") {
      throw new Error("Only a pending approval run can renew its workspace lease.");
    }
    if (run.trust_state !== "trusted_write") {
      throw new Error("The workspace is no longer trusted for command execution.");
    }

    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + leaseTtlMs).toISOString();
    let leaseId: string = randomUUID();
    let acquired = false;
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.sqlite
        .prepare(
          "UPDATE workspace_leases SET released_at = ? " +
            "WHERE released_at IS NULL AND expires_at <= ?",
        )
        .run(now, now);
      const existing = this.sqlite
        .prepare(
          "SELECT id FROM workspace_leases WHERE run_id = ? AND released_at IS NULL",
        )
        .get(runId) as { id: string } | undefined;
      if (existing) {
        leaseId = existing.id;
        this.sqlite
          .prepare("UPDATE workspace_leases SET expires_at = ? WHERE id = ?")
          .run(expiresAt, leaseId);
      } else {
        this.sqlite
          .prepare(
            "INSERT INTO workspace_leases " +
              "(id, project_id, run_id, mode, workspace_path, acquired_at, expires_at) " +
              "VALUES (?, ?, ?, 'exclusive', ?, ?, ?)",
          )
          .run(
            leaseId,
            run.project_id,
            runId,
            run.root_path,
            now,
            expiresAt,
          );
        acquired = true;
      }
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      if (
        error instanceof Error &&
        (error.message.includes("workspace_leases_one_active_exclusive") ||
          error.message.includes("UNIQUE constraint failed: workspace_leases.project_id"))
      ) {
        throw new WorkspaceLeaseConflictError();
      }
      throw error;
    }
    if (acquired) {
      await this.appendWorkspaceAudit("workspace.lease_acquired", "runtime", {
        projectId: run.project_id,
        runId,
        leaseId,
        expiresAt,
        recovered: true,
      });
    }
    return leaseId;
  }

  appendRunEvent(event: NormalizedRunEvent): void {
    this.sqlite
      .prepare(
        "INSERT INTO run_events (id, run_id, sequence, type, payload_json, timestamp) " +
          "VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        event.id,
        event.runId,
        event.sequence,
        event.type,
        JSON.stringify(event.payload),
        event.timestamp,
      );
  }

  markRunAwaitingApproval(runId: string): void {
    const now = new Date().toISOString();
    this.sqlite
      .prepare("UPDATE agent_runs SET status = 'awaiting_approval' WHERE id = ? AND status = 'running'")
      .run(runId);
    this.sqlite
      .prepare(
        "UPDATE tasks SET status = 'awaiting_approval', updated_at = ? " +
          "WHERE id = (SELECT task_id FROM agent_runs WHERE id = ?)",
      )
      .run(now, runId);
  }

  recordApprovalRequest(runId: string, proposal: ProposedAction): void {
    this.sqlite
      .prepare(
        "INSERT INTO approval_requests " +
          "(id, run_id, proposal_id, proposal_json, status, requested_at) " +
          "VALUES (?, ?, ?, ?, 'pending', ?)",
      )
      .run(
        randomUUID(),
        runId,
        proposal.id,
        JSON.stringify(proposal),
        new Date().toISOString(),
      );
  }

  resolveApproval(
    proposalId: string,
    decision: "approved" | "denied",
    reviewerId: string,
    reason: string,
  ): void {
    const result = this.sqlite
      .prepare(
        "UPDATE approval_requests SET status = ?, reviewer_id = ?, review_reason = ?, reviewed_at = ? " +
          "WHERE proposal_id = ? AND status = 'pending'",
      )
      .run(decision, reviewerId, reason, new Date().toISOString(), proposalId);
    if (result.changes !== 1) {
      throw new Error("Approval was already resolved or was not found.");
    }
  }

  async finishRun(runId: string, status: "completed" | "failed" | "cancelled") {
    const now = new Date().toISOString();
    const lease = this.sqlite
      .prepare(
        "SELECT id, project_id FROM workspace_leases WHERE run_id = ? AND released_at IS NULL",
      )
      .get(runId) as { id: string; project_id: string } | undefined;
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      this.sqlite
        .prepare(
          "UPDATE agent_runs SET status = ?, completed_at = ? WHERE id = ?",
        )
        .run(status, now, runId);
      this.sqlite
        .prepare("UPDATE tasks SET status = ?, updated_at = ? WHERE id = (SELECT task_id FROM agent_runs WHERE id = ?)")
        .run(status, now, runId);
      this.sqlite
        .prepare(
          "UPDATE workspace_leases SET released_at = ? WHERE run_id = ? AND released_at IS NULL",
        )
        .run(now, runId);
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
    if (lease) {
      await this.appendWorkspaceAudit("workspace.lease_released", "runtime", {
        projectId: lease.project_id,
        runId,
        leaseId: lease.id,
        status,
      });
    }
  }

  private toWorkspace(row: ProjectRow): WorkspaceDescriptor {
    return workspaceDescriptorSchema.parse({
      projectId: row.id,
      name: row.name,
      canonicalPath: row.root_path,
      trustState: row.trust_state,
      trustedAt: row.trusted_at,
    });
  }

  private appendWorkspaceAudit(
    type: Extract<AuditRecord["type"], `workspace.${string}`>,
    actorId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.append(
      auditRecordSchema.parse({
        id: randomUUID(),
        type,
        proposalId: null,
        actorId,
        timestamp: new Date().toISOString(),
        metadata,
      }),
    );
  }
}
