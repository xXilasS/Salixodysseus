import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import type {
  NormalizedRunEvent,
  ProposedAction,
  StartRunRequest,
} from "@odysseus/runtime-protocol";

import { openRuntimeDatabase } from "./runtime-database.js";
import {
  RuntimeStore,
  WorkspaceLeaseConflictError,
} from "./runtime-store.js";

const migrationsPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../drizzle",
);
const databases: ReturnType<typeof openRuntimeDatabase>[] = [];

afterEach(() => {
  for (const database of databases.splice(0)) {
    database.sqlite.close();
  }
});

function request(projectId: string, cwd: string): StartRunRequest {
  const taskId = randomUUID();
  return {
    task: {
      id: taskId,
      projectId,
      title: "Lease test",
      prompt: "Test the exclusive lease.",
      acceptanceCriteria: ["No overlapping writer."],
      createdAt: new Date().toISOString(),
    },
    runId: randomUUID(),
    providerId: "fake",
    cwd,
    billingMode: "mock",
    permissionProfile: "plan",
  };
}

describe("runtime store workspace leases", () => {
  it("persists and clears an explicitly configured provider executable", () => {
    const database = openRuntimeDatabase(":memory:", migrationsPath);
    databases.push(database);
    const store = new RuntimeStore(database.sqlite);
    store.saveProviderInstallation({
      providerId: "codex",
      installed: true,
      healthy: true,
      executablePath: "C:\\tools\\codex.exe",
      version: "codex-cli 1.2.3",
      billingModes: ["subscription"],
      structuredMode: "supported",
      nativeMode: "degraded",
      detail: "Configured for testing.",
    });

    expect(store.getConfiguredProviderExecutable("codex")).toBe(
      "C:\\tools\\codex.exe",
    );
    store.clearProviderInstallation("codex");
    expect(store.getConfiguredProviderExecutable("codex")).toBeNull();
  });

  it("rehydrates ordered events, exact approval data, and an expired pending lease", async () => {
    const database = openRuntimeDatabase(":memory:", migrationsPath);
    databases.push(database);
    const store = new RuntimeStore(database.sqlite);
    const workspace = await store.trustWorkspace({
      canonicalPath: process.cwd(),
      name: "Recovery test",
      trustState: "trusted_write",
      actorId: "test-user",
    });
    if (!workspace.projectId) {
      throw new Error("Trusted project ID was missing.");
    }
    const run = request(workspace.projectId, workspace.canonicalPath);
    await store.createRunWithExclusiveLease(run);
    const proposal: ProposedAction = {
      id: randomUUID(),
      taskId: run.task.id,
      runId: run.runId,
      providerId: "fake",
      source: "mock",
      summary: "[MOCK] Recover the exact Node version check.",
      confidence: 1,
      createdAt: new Date().toISOString(),
      action: "run_command",
      params: {
        executable: "node",
        args: ["--version"],
        cwd: workspace.canonicalPath,
        rationale: "Verify exact persisted proposal binding.",
      },
    };
    const event = (
      sequence: number,
      type: NormalizedRunEvent["type"],
      payload: Record<string, unknown>,
    ): NormalizedRunEvent => ({
      id: randomUUID(),
      runId: run.runId,
      taskId: run.task.id,
      providerId: "fake",
      sequence,
      type,
      timestamp: new Date().toISOString(),
      payload,
    });
    store.recordApprovalRequest(run.runId, proposal);
    store.appendRunEvent(event(1, "approval.required", { proposal }));
    store.appendRunEvent(event(2, "run.awaiting_approval", {}));
    store.markRunAwaitingApproval(run.runId);

    const [snapshot] = store.listRecentRuns(workspace.projectId, 1);
    expect(snapshot).toMatchObject({
      runId: run.runId,
      taskId: run.task.id,
      projectId: workspace.projectId,
      status: "awaiting_approval",
      approval: { status: "pending", proposal },
    });
    expect(snapshot?.events.map((candidate) => candidate.sequence)).toEqual([
      1, 2,
    ]);

    database.sqlite
      .prepare("UPDATE workspace_leases SET expires_at = ? WHERE run_id = ?")
      .run(new Date(0).toISOString(), run.runId);
    await expect(store.renewRunLease(run.runId)).resolves.toEqual(
      expect.any(String),
    );
    const activeLeases = database.sqlite
      .prepare(
        "SELECT COUNT(*) AS count FROM workspace_leases WHERE run_id = ? AND released_at IS NULL",
      )
      .get(run.runId) as { count: number };
    expect(activeLeases.count).toBe(1);
  });

  it("allows only one active exclusive run and releases it terminally", async () => {
    const database = openRuntimeDatabase(":memory:", migrationsPath);
    databases.push(database);
    const store = new RuntimeStore(database.sqlite);
    const workspace = await store.trustWorkspace({
      canonicalPath: process.cwd(),
      name: "Store test",
      trustState: "trusted_write",
      actorId: "test-user",
    });
    const projectId = workspace.projectId;
    if (!projectId) {
      throw new Error("Trusted project ID was missing.");
    }
    const first = request(projectId, workspace.canonicalPath);
    const overlapping = request(projectId, workspace.canonicalPath);

    await store.createRunWithExclusiveLease(first);
    await expect(
      store.createRunWithExclusiveLease(overlapping),
    ).rejects.toBeInstanceOf(WorkspaceLeaseConflictError);

    await store.finishRun(first.runId, "completed");
    const afterRelease = request(projectId, workspace.canonicalPath);
    await expect(
      store.createRunWithExclusiveLease(afterRelease),
    ).resolves.toEqual(expect.any(String));
  });

  it("chains audit hashes across trust and lease transitions", async () => {
    const database = openRuntimeDatabase(":memory:", migrationsPath);
    databases.push(database);
    const store = new RuntimeStore(database.sqlite);
    const workspace = await store.trustWorkspace({
      canonicalPath: process.cwd(),
      name: "Audit test",
      trustState: "trusted_write",
      actorId: "test-user",
    });
    if (!workspace.projectId) {
      throw new Error("Trusted project ID was missing.");
    }
    const run = request(workspace.projectId, workspace.canonicalPath);
    await store.createRunWithExclusiveLease(run);

    const records = database.sqlite
      .prepare(
        "SELECT previous_hash, record_hash FROM audit_records ORDER BY rowid",
      )
      .all() as unknown as Array<{
      previous_hash: string | null;
      record_hash: string;
    }>;
    expect(records).toHaveLength(2);
    expect(records[0]?.previous_hash).toBeNull();
    expect(records[1]?.previous_hash).toBe(records[0]?.record_hash);
    expect(records[1]?.record_hash).toMatch(/^[a-f0-9]{64}$/);
  });
});
