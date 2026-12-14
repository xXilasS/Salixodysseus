import { randomUUID } from "node:crypto";

import {
  approvalReviewSchema,
  auditRecordSchema,
  executionResultSchema,
  proposedActionSchema,
  type ApprovalReview,
  type AuditRecord,
  type ExecutionResult,
  type ProposedAction,
} from "@odysseus/runtime-protocol";

export interface AuditSink {
  append(record: AuditRecord): Promise<void>;
}

export interface ProposedActionExecutor {
  execute(proposal: ProposedAction): Promise<ExecutionResult>;
}

export class ProposalValidationError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "ProposalValidationError";
  }
}

export class InMemoryAuditSink implements AuditSink {
  readonly records: AuditRecord[] = [];

  async append(record: AuditRecord): Promise<void> {
    this.records.push(auditRecordSchema.parse(record));
  }
}

export class ProposeApprovePipeline {
  private readonly recordedProposals = new Map<string, string>();

  public constructor(
    private readonly audit: AuditSink,
    private readonly executor: ProposedActionExecutor,
  ) {}

  restoreProposal(input: unknown): ProposedAction {
    const parsed = proposedActionSchema.safeParse(input);
    if (!parsed.success) {
      throw new ProposalValidationError(
        "Persisted proposal failed validation and was not restored.",
      );
    }
    this.recordedProposals.set(parsed.data.id, JSON.stringify(parsed.data));
    return parsed.data;
  }

  async recordProposal(
    input: unknown,
    actorId = "provider",
  ): Promise<ProposedAction> {
    const parsed = proposedActionSchema.safeParse(input);
    if (!parsed.success) {
      await this.appendAudit("action.invalid", null, actorId, {
        issues: parsed.error.issues.map((issue) => ({
          code: issue.code,
          path: issue.path,
          message: issue.message,
        })),
      });
      throw new ProposalValidationError("Provider proposal failed validation.");
    }

    await this.appendAudit("action.proposed", parsed.data.id, actorId, {
      proposal: parsed.data,
    });
    this.recordedProposals.set(parsed.data.id, JSON.stringify(parsed.data));
    return parsed.data;
  }

  async deny(
    proposalInput: unknown,
    reviewerId: string,
    reason: string,
  ): Promise<ApprovalReview> {
    const proposal = await this.revalidateForReview(proposalInput, reviewerId);
    const review = approvalReviewSchema.parse({
      id: randomUUID(),
      proposalId: proposal.id,
      decision: "denied",
      reviewerId,
      reason,
      reviewedAt: new Date().toISOString(),
    });

    await this.appendAudit("action.denied", proposal.id, reviewerId, {
      proposal,
      review,
    });
    return review;
  }

  async approveAndExecute(
    proposalInput: unknown,
    reviewerId: string,
    reason: string,
  ): Promise<ExecutionResult> {
    const proposal = await this.revalidateForReview(proposalInput, reviewerId);

    if (proposal.action === "clarify") {
      const result = executionResultSchema.parse({
        ok: false,
        message: "Clarification proposals cannot be executed.",
        artifactIds: [],
      });
      await this.appendAudit("action.failed", proposal.id, reviewerId, {
        proposal,
        result,
      });
      return result;
    }

    const review = approvalReviewSchema.parse({
      id: randomUUID(),
      proposalId: proposal.id,
      decision: "approved",
      reviewerId,
      reason,
      reviewedAt: new Date().toISOString(),
    });
    await this.appendAudit("action.approved", proposal.id, reviewerId, {
      proposal,
      review,
    });

    try {
      const result = executionResultSchema.parse(
        await this.executor.execute(proposal),
      );
      await this.appendAudit(
        result.ok ? "action.executed" : "action.failed",
        proposal.id,
        reviewerId,
        { proposal, review, result },
      );
      return result;
    } catch (error) {
      const result = executionResultSchema.parse({
        ok: false,
        message:
          error instanceof Error ? error.message : "Unexpected execution error.",
        artifactIds: [],
      });
      await this.appendAudit("action.failed", proposal.id, reviewerId, {
        proposal,
        review,
        result,
      });
      return result;
    }
  }

  private async revalidateForReview(
    proposalInput: unknown,
    actorId: string,
  ): Promise<ProposedAction> {
    const parsed = proposedActionSchema.safeParse(proposalInput);
    if (!parsed.success) {
      await this.appendAudit("action.invalid", null, actorId, {
        issues: parsed.error.issues.map((issue) => ({
          code: issue.code,
          path: issue.path,
          message: issue.message,
        })),
      });
      throw new ProposalValidationError(
        "Reviewed proposal failed validation and was not executed.",
      );
    }
    const recorded = this.recordedProposals.get(parsed.data.id);
    if (recorded === undefined || recorded !== JSON.stringify(parsed.data)) {
      await this.appendAudit("action.invalid", parsed.data.id, actorId, {
        reason: recorded === undefined ? "proposal_not_recorded" : "proposal_tampered",
      });
      throw new ProposalValidationError(
        "Reviewed proposal did not exactly match the recorded proposal.",
      );
    }
    return parsed.data;
  }

  private async appendAudit(
    type: AuditRecord["type"],
    proposalId: string | null,
    actorId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.append(
      auditRecordSchema.parse({
        id: randomUUID(),
        type,
        proposalId,
        actorId,
        timestamp: new Date().toISOString(),
        metadata,
      }),
    );
  }
}
