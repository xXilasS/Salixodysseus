import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import type {
  ExecutionResult,
  ProposedAction,
} from "@odysseus/runtime-protocol";

import { extractJson } from "./json.js";
import {
  InMemoryAuditSink,
  ProposalValidationError,
  ProposeApprovePipeline,
  type ProposedActionExecutor,
} from "./pipeline.js";

function commandProposal(): ProposedAction {
  return {
    id: randomUUID(),
    taskId: randomUUID(),
    runId: randomUUID(),
    providerId: "fake",
    source: "mock",
    summary: "[MOCK] Read the Node version.",
    confidence: 1,
    createdAt: new Date().toISOString(),
    action: "run_command",
    params: {
      executable: "node",
      args: ["--version"],
      cwd: "C:\\workspace",
      rationale: "Confirm the runtime.",
    },
  };
}

class RecordingExecutor implements ProposedActionExecutor {
  calls: ProposedAction[] = [];

  public constructor(private readonly result: ExecutionResult) {}

  async execute(proposal: ProposedAction): Promise<ExecutionResult> {
    this.calls.push(proposal);
    return this.result;
  }
}

describe("extractJson", () => {
  it("parses fenced JSON from noisy provider output", () => {
    const fence = String.fromCharCode(96).repeat(3);
    const noisy =
      "Sure. Here is the proposal:\n" +
      fence +
      "json\n" +
      "{\"action\":\"run_command\",\"params\":{\"rationale\":\"brace { in text\"}}\n" +
      fence +
      "\nReview it.";

    expect(extractJson(noisy)).toEqual({
      action: "run_command",
      params: { rationale: "brace { in text" },
    });
  });

  it("rejects unbalanced provider JSON", () => {
    expect(() => extractJson("answer {\"action\":\"run_command\"")).toThrow(
      "Unbalanced JSON",
    );
  });
});

describe("propose, approve, execute, audit pipeline", () => {
  it("restores an exact persisted proposal without duplicating its audit record", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Recovered command executed.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = pipeline.restoreProposal(commandProposal());

    expect(audit.records).toHaveLength(0);
    await expect(
      pipeline.approveAndExecute(
        proposal,
        "user-1",
        "Reviewed after runtime recovery.",
      ),
    ).resolves.toMatchObject({ ok: true });
    expect(executor.calls).toEqual([proposal]);
    expect(audit.records.map((record) => record.type)).toEqual([
      "action.approved",
      "action.executed",
    ]);
  });

  it("keeps exact binding after restoring a proposal", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = pipeline.restoreProposal(commandProposal());
    if (proposal.action !== "run_command") {
      throw new Error("Expected a command proposal.");
    }
    const tampered: ProposedAction = {
      ...proposal,
      params: { ...proposal.params, args: ["--help"] },
    };

    await expect(
      pipeline.approveAndExecute(
        tampered,
        "user-1",
        "Attempted recovered mutation.",
      ),
    ).rejects.toBeInstanceOf(ProposalValidationError);
    expect(executor.calls).toHaveLength(0);
  });

  it("does not execute a valid proposal before approval", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Executed.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = commandProposal();

    await pipeline.recordProposal(proposal);

    expect(executor.calls).toHaveLength(0);
    expect(audit.records.map((record) => record.type)).toEqual([
      "action.proposed",
    ]);
  });

  it("revalidates, executes after approval, and audits success", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Node version captured.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = await pipeline.recordProposal(commandProposal());

    const result = await pipeline.approveAndExecute(
      proposal,
      "user-1",
      "Run the read-only check.",
    );

    expect(result.ok).toBe(true);
    expect(executor.calls).toHaveLength(1);
    expect(audit.records.map((record) => record.type)).toEqual([
      "action.proposed",
      "action.approved",
      "action.executed",
    ]);
  });

  it("rejects a tampered reviewed proposal", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = await pipeline.recordProposal(commandProposal());
    const tampered = { ...proposal, action: "drop_database" };

    await expect(
      pipeline.approveAndExecute(tampered, "user-1", "Approve."),
    ).rejects.toBeInstanceOf(ProposalValidationError);
    expect(executor.calls).toHaveLength(0);
    expect(audit.records.at(-1)?.type).toBe("action.invalid");
  });

  it("rejects a schema-valid mutation of a recorded proposal", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = await pipeline.recordProposal(commandProposal());
    if (proposal.action !== "run_command") {
      throw new Error("Expected a command proposal.");
    }
    const tampered: ProposedAction = {
      ...proposal,
      params: {
        ...proposal.params,
        args: ["-e", "require('node:fs').writeFileSync('unexpected', 'x')"],
      },
    };

    await expect(
      pipeline.approveAndExecute(tampered, "user-1", "Approve."),
    ).rejects.toBeInstanceOf(ProposalValidationError);
    expect(executor.calls).toHaveLength(0);
    expect(audit.records.at(-1)?.metadata.reason).toBe("proposal_tampered");
  });

  it("rejects a valid proposal that was never recorded", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);

    await expect(
      pipeline.approveAndExecute(commandProposal(), "user-1", "Approve."),
    ).rejects.toBeInstanceOf(ProposalValidationError);
    expect(executor.calls).toHaveLength(0);
    expect(audit.records.at(-1)?.metadata.reason).toBe("proposal_not_recorded");
  });

  it("refuses clarification proposals", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal: ProposedAction = {
      id: randomUUID(),
      taskId: randomUUID(),
      runId: randomUUID(),
      providerId: "fake",
      source: "mock",
      summary: "[MOCK] More information is required.",
      confidence: 0,
      createdAt: new Date().toISOString(),
      action: "clarify",
      params: { question: "Which workspace should be used?" },
    };

    await pipeline.recordProposal(proposal);
    const result = await pipeline.approveAndExecute(
      proposal,
      "user-1",
      "Attempted approval.",
    );

    expect(result.ok).toBe(false);
    expect(executor.calls).toHaveLength(0);
    expect(audit.records.at(-1)?.type).toBe("action.failed");
  });

  it("audits executor failures", async () => {
    const audit = new InMemoryAuditSink();
    const executor: ProposedActionExecutor = {
      async execute(): Promise<ExecutionResult> {
        throw new Error("Deterministic writer failed.");
      },
    };
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = await pipeline.recordProposal(commandProposal());

    const result = await pipeline.approveAndExecute(
      proposal,
      "user-1",
      "Approved.",
    );

    expect(result).toMatchObject({
      ok: false,
      message: "Deterministic writer failed.",
    });
    expect(audit.records.at(-1)?.type).toBe("action.failed");
  });

  it("records denials without executing", async () => {
    const audit = new InMemoryAuditSink();
    const executor = new RecordingExecutor({
      ok: true,
      message: "Should not run.",
      artifactIds: [],
    });
    const pipeline = new ProposeApprovePipeline(audit, executor);
    const proposal = await pipeline.recordProposal(commandProposal());

    const review = await pipeline.deny(
      proposal,
      "user-1",
      "Command is unnecessary.",
    );

    expect(review.decision).toBe("denied");
    expect(executor.calls).toHaveLength(0);
    expect(audit.records.at(-1)?.type).toBe("action.denied");
  });
});
