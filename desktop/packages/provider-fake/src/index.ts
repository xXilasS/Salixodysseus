import { randomUUID } from "node:crypto";

import type { AgentProviderAdapter } from "@odysseus/runtime-core";
import {
  normalizedRunEventSchema,
  proposedActionSchema,
  startRunRequestSchema,
  type NormalizedRunEvent,
  type ProposedAction,
  type StartRunRequest,
} from "@odysseus/runtime-protocol";

export class FakeProvider implements AgentProviderAdapter {
  readonly id = "fake" as const;
  private readonly cancelledRuns = new Set<string>();

  async probe() {
    return {
      providerId: this.id,
      installed: true,
      healthy: true,
      executablePath: null,
      version: "deterministic-1",
      billingModes: ["mock" as const],
      structuredMode: "supported" as const,
      nativeMode: "unsupported" as const,
      detail: "Deterministic fake provider. No model or subscription is used.",
    };
  }

  async capabilities() {
    return {
      providerId: this.id,
      supportsResume: false,
      supportsNativeMode: false,
      supportsStructuredMode: true,
      supportsApprovals: true,
      permissionProfiles: [
        "plan" as const,
        "workspace_write" as const,
        "workspace_network" as const,
      ],
    };
  }

  async *startRun(
    requestInput: StartRunRequest,
  ): AsyncIterable<NormalizedRunEvent> {
    const request = startRunRequestSchema.parse(requestInput);
    let sequence = 0;
    const event = (
      type: NormalizedRunEvent["type"],
      payload: Record<string, unknown>,
    ): NormalizedRunEvent =>
      normalizedRunEventSchema.parse({
        id: randomUUID(),
        runId: request.runId,
        taskId: request.task.id,
        providerId: this.id,
        sequence: (sequence += 1),
        type,
        timestamp: new Date().toISOString(),
        payload,
      });

    yield event("run.started", {
      label: "[MOCK]",
      detail: "Deterministic fake run started.",
    });

    if (this.cancelledRuns.has(request.runId)) {
      yield event("run.cancelled", { label: "[MOCK]" });
      return;
    }

    yield event("model.message.completed", {
      text: "[MOCK] I produced a deterministic proposal for contract testing.",
      source: "mock",
    });

    const proposal = this.propose(request);
    yield event("approval.required", { proposal });
    yield event("run.awaiting_approval", { proposalId: proposal.id });
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelledRuns.add(runId);
  }

  async dispose(): Promise<void> {
    this.cancelledRuns.clear();
  }

  propose(request: StartRunRequest): ProposedAction {
    const wantsClarification = /\b(clarify|ambiguous|unsure)\b/i.test(
      request.task.prompt,
    );
    const metadata = {
      id: randomUUID(),
      taskId: request.task.id,
      runId: request.runId,
      providerId: this.id,
      source: "mock" as const,
      createdAt: new Date().toISOString(),
    };

    if (wantsClarification) {
      return proposedActionSchema.parse({
        ...metadata,
        summary: "[MOCK] More information is required before any action.",
        confidence: 0,
        action: "clarify",
        params: {
          question: "Please clarify the intended deterministic test action.",
        },
      });
    }

    return proposedActionSchema.parse({
      ...metadata,
      summary: "[MOCK] Run a read-only Node version check.",
      confidence: 1,
      action: "run_command",
      params: {
        executable: "node",
        args: ["--version"],
        cwd: request.cwd,
        rationale: "Exercise the approval contract without mutating the host.",
      },
    });
  }
}
