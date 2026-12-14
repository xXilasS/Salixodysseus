import { randomUUID } from "node:crypto";

import type { NormalizedRunEvent } from "@odysseus/runtime-protocol";
import { describe, expect, it } from "vitest";

import {
  hasTerminalRunEvent,
  isTerminalRunPhase,
  latestValidProposal,
  nextActiveRunId,
  reconcileWorkspace,
  runPhase,
} from "./renderer-model.js";

function approvalEvent(proposal: unknown): NormalizedRunEvent {
  return {
    id: randomUUID(),
    runId: randomUUID(),
    taskId: randomUUID(),
    providerId: "fake",
    sequence: 1,
    type: "approval.required",
    timestamp: new Date().toISOString(),
    payload: { proposal },
  };
}

function runEvent(
  runId: string,
  type: NormalizedRunEvent["type"],
): NormalizedRunEvent {
  return {
    id: randomUUID(),
    runId,
    taskId: randomUUID(),
    providerId: "codex",
    sequence: 1,
    type,
    timestamp: new Date().toISOString(),
    payload: {},
  };
}

describe("renderer run model", () => {
  it("shows only schema-valid proposals", () => {
    const valid = {
      id: randomUUID(),
      taskId: randomUUID(),
      runId: randomUUID(),
      providerId: "fake",
      source: "mock",
      summary: "[MOCK] Check Node.",
      confidence: 1,
      createdAt: new Date().toISOString(),
      action: "run_command",
      params: {
        executable: "node",
        args: ["--version"],
        cwd: "C:\\workspace",
        rationale: "Test the approval boundary.",
      },
    };

    expect(latestValidProposal([approvalEvent(valid)])).toMatchObject({
      action: "run_command",
      source: "mock",
    });
    expect(
      latestValidProposal([
        approvalEvent({ ...valid, action: "danger.execute" }),
      ]),
    ).toBeNull();
  });

  it("derives the visible phase from the ordered event stream", () => {
    const event = approvalEvent({});
    expect(runPhase([])).toBe("idle");
    expect(runPhase([event])).toBe("approval.required");
  });

  it("ends only the matching active run on a terminal event", () => {
    const activeRunId = randomUUID();
    const previousRunId = randomUUID();

    expect(nextActiveRunId(activeRunId, runEvent(activeRunId, "run.completed"))).toBeNull();
    expect(nextActiveRunId(activeRunId, runEvent(previousRunId, "run.completed"))).toBe(
      activeRunId,
    );
    expect(isTerminalRunPhase("run.cancelled")).toBe(true);
  });

  it("prevents a late start response from reactivating a completed run", () => {
    const runId = randomUUID();
    const events = [
      runEvent(runId, "run.started"),
      runEvent(runId, "run.completed"),
    ];

    expect(hasTerminalRunEvent(events, runId)).toBe(true);
    expect(hasTerminalRunEvent(events, randomUUID())).toBe(false);
  });
});

describe("workspace snapshot reconciliation", () => {
  it("selects persisted write trust when readiness arrives after mount", () => {
    const persisted = {
      projectId: randomUUID(),
      name: "Persisted workspace",
      canonicalPath: "C:\\workspace",
      trustState: "trusted_write" as const,
      trustedAt: new Date().toISOString(),
    };

    expect(reconcileWorkspace(null, [persisted])).toEqual(persisted);
  });

  it("refreshes the current workspace by project identity", () => {
    const projectId = randomUUID();
    const selected = {
      projectId,
      name: "Workspace",
      canonicalPath: "C:\\workspace",
      trustState: "trusted_write" as const,
      trustedAt: new Date().toISOString(),
    };
    const revoked = {
      ...selected,
      trustState: "untrusted" as const,
      trustedAt: null,
    };

    expect(reconcileWorkspace(selected, [revoked])).toEqual(revoked);
  });
});
