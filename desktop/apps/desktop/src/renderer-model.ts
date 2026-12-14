import {
  proposedActionSchema,
  type NormalizedRunEvent,
  type ProposedAction,
  type WorkspaceDescriptor,
} from "@odysseus/runtime-protocol";

export function reconcileWorkspace(
  current: WorkspaceDescriptor | null,
  available: WorkspaceDescriptor[],
): WorkspaceDescriptor | null {
  if (current?.projectId) {
    return (
      available.find(
        (candidate) => candidate.projectId === current.projectId,
      ) ?? current
    );
  }
  return (
    available.find(
      (candidate) => candidate.trustState === "trusted_write",
    ) ?? current
  );
}

export function latestValidProposal(
  events: NormalizedRunEvent[],
): ProposedAction | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event?.type !== "approval.required") {
      continue;
    }
    const parsed = proposedActionSchema.safeParse(event.payload.proposal);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return null;
}

export function runPhase(events: NormalizedRunEvent[]): string {
  return events.at(-1)?.type ?? "idle";
}

export function isTerminalRunPhase(phase: string): boolean {
  return ["run.completed", "run.failed", "run.cancelled"].includes(phase);
}

export function nextActiveRunId(
  currentRunId: string | null,
  event: NormalizedRunEvent,
): string | null {
  if (isTerminalRunPhase(event.type)) {
    return currentRunId === event.runId ? null : currentRunId;
  }
  return currentRunId ?? event.runId;
}

export function hasTerminalRunEvent(
  events: NormalizedRunEvent[],
  runId: string,
): boolean {
  return events.some(
    (event) => event.runId === runId && isTerminalRunPhase(event.type),
  );
}
