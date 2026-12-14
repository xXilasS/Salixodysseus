import { randomUUID } from "node:crypto";

import {
  CodexProvider,
  CodexProviderProbe,
} from "@odysseus/provider-codex";
import { FakeProvider } from "@odysseus/provider-fake";
import {
  ProposeApprovePipeline,
  type AgentProviderAdapter,
} from "@odysseus/runtime-core";
import {
  openRuntimeDatabase,
  RuntimeStore,
  WorkspaceLeaseConflictError,
} from "@odysseus/runtime-db";
import {
  normalizedRunEventSchema,
  proposedActionSchema,
  RPC_PROTOCOL_VERSION,
  rpcCancelRunParamsSchema,
  rpcClearCodexResultSchema,
  rpcConfigureCodexParamsSchema,
  rpcConfigureCodexResultSchema,
  rpcInspectWorkspaceParamsSchema,
  rpcListRecentRunsParamsSchema,
  rpcListRecentRunsResultSchema,
  rpcProviderListResultSchema,
  rpcResolveApprovalParamsSchema,
  rpcResolveApprovalResultSchema,
  rpcRevokeWorkspaceTrustParamsSchema,
  rpcStartRunParamsSchema,
  rpcStartRunResultSchema,
  rpcTrustWorkspaceParamsSchema,
  rpcWorkspaceListResultSchema,
  rpcWorkspaceResultSchema,
  type NormalizedRunEvent,
  type PersistedRunSnapshot,
  type ProviderId,
  type ProposedAction,
  type RpcCancelRunResult,
  type StartRunRequest,
  type WorkspaceDescriptor,
} from "@odysseus/runtime-protocol";
import {
  LocalRpcServer,
  RPC_ERROR_CODES,
  RpcMethodError,
  type RpcServerContext,
} from "@odysseus/runtime-rpc";

import { TerminalProposalExecutor } from "./terminal-executor.js";
import {
  canonicalizeWorkspaceRoot,
  WorkspaceSecurityError,
} from "./workspace-security.js";

type RunStatus =
  | "running"
  | "awaiting_approval"
  | "completed"
  | "cancelled"
  | "failed";

interface TrackedRun {
  readonly runId: string;
  readonly taskId: string;
  readonly providerId: ProviderId;
  readonly controller: AbortController;
  context: RpcServerContext;
  readonly workspace: WorkspaceDescriptor;
  readonly pipeline: ProposeApprovePipeline;
  sequence: number;
  status: RunStatus;
  proposal: ProposedAction | null;
  resolvingApproval: boolean;
}

export interface AgentDaemonOptions {
  endpoint: string;
  token: string;
  databasePath?: string;
  migrationsPath: string;
  ptyHostPath: string;
  maxTrackedRuns?: number;
}

export class AgentDaemon {
  readonly endpoint: string;
  readonly startedAt = new Date().toISOString();

  private readonly fakeProvider = new FakeProvider();
  private codexProvider: CodexProvider | null = null;
  private readonly database;
  private readonly store: RuntimeStore;
  private readonly ptyHostPath: string;
  private readonly runs = new Map<string, TrackedRun>();
  private readonly maxTrackedRuns: number;
  private readonly rpc: LocalRpcServer;

  constructor(options: AgentDaemonOptions) {
    this.endpoint = options.endpoint;
    this.ptyHostPath = options.ptyHostPath;
    this.database = openRuntimeDatabase(
      options.databasePath ?? ":memory:",
      options.migrationsPath,
    );
    this.store = new RuntimeStore(this.database.sqlite);
    const configuredCodex = this.store.getConfiguredProviderExecutable("codex");
    if (configuredCodex) {
      try {
        this.codexProvider = new CodexProvider({
          executablePath: configuredCodex,
        });
      } catch {
        this.codexProvider = null;
      }
    }
    this.maxTrackedRuns = options.maxTrackedRuns ?? 64;
    this.rpc = new LocalRpcServer({
      endpoint: options.endpoint,
      token: options.token,
      handler: (method, params, context) =>
        this.handle(method, params, context),
    });
  }

  start(): Promise<void> {
    return this.rpc.start();
  }

  async stop(): Promise<void> {
    for (const run of this.runs.values()) {
      run.controller.abort();
    }
    this.runs.clear();
    await Promise.all([
      this.fakeProvider.dispose(),
      this.codexProvider?.dispose() ?? Promise.resolve(),
    ]);
    await this.rpc.stop();
    this.database.sqlite.close();
  }

  private async handle(
    method: string,
    params: Record<string, unknown>,
    context: RpcServerContext,
  ): Promise<unknown> {
    switch (method) {
      case "health.check":
        return {
          service: "odysseus-agentd",
          protocolVersion: RPC_PROTOCOL_VERSION,
          pid: process.pid,
          startedAt: this.startedAt,
        };
      case "providers.list": {
        const [fake, codex] = await Promise.all([
          this.fakeProvider.probe(),
          this.probeCodex(),
        ]);
        const result = { providers: [fake, codex] };
        return rpcProviderListResultSchema.parse(result);
      }
      case "providers.codex.configure":
        return this.configureCodex(params);
      case "providers.codex.clear":
        return this.clearCodex();
      case "runs.start":
        return this.startRun(params, context);
      case "runs.recent":
        return this.listRecentRuns(params, context);
      case "runs.cancel":
        return this.cancelRun(params);
      case "approvals.resolve":
        return this.resolveApproval(params);
      case "workspaces.inspect":
        return this.inspectWorkspace(params);
      case "workspaces.trust":
        return this.trustWorkspace(params);
      case "workspaces.revoke":
        return this.revokeWorkspaceTrust(params);
      case "workspaces.list":
        return rpcWorkspaceListResultSchema.parse({
          workspaces: this.store.listWorkspaces(),
        });
      default:
        throw new RpcMethodError(
          RPC_ERROR_CODES.methodNotFound,
          "Method not found",
        );
    }
  }

  private probeCodex() {
    return new CodexProviderProbe({
      explicitExecutablePath:
        this.store.getConfiguredProviderExecutable("codex"),
    }).probe();
  }

  private async configureCodex(input: Record<string, unknown>) {
    const parsed = rpcConfigureCodexParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid Codex executable configuration",
      );
    }
    if (
      [...this.runs.values()].some(
        (run) =>
          run.providerId === "codex" &&
          !["completed", "failed", "cancelled"].includes(run.status),
      )
    ) {
      throw new RpcMethodError(-32031, "A Codex run is currently active.");
    }
    const probe = await new CodexProviderProbe({
      explicitExecutablePath: parsed.data.executablePath,
    }).probe();
    if (!probe.executablePath || !probe.version) {
      throw new RpcMethodError(-32030, probe.detail);
    }
    const replacement = new CodexProvider({
      executablePath: probe.executablePath,
    });
    await this.codexProvider?.dispose();
    this.codexProvider = replacement;
    this.store.saveProviderInstallation(probe);
    return rpcConfigureCodexResultSchema.parse({ provider: probe });
  }

  private async clearCodex() {
    if (
      [...this.runs.values()].some(
        (run) =>
          run.providerId === "codex" &&
          !["completed", "failed", "cancelled"].includes(run.status),
      )
    ) {
      throw new RpcMethodError(-32031, "A Codex run is currently active.");
    }
    await this.codexProvider?.dispose();
    this.codexProvider = null;
    this.store.clearProviderInstallation("codex");
    return rpcClearCodexResultSchema.parse({ cleared: true });
  }

  private providerFor(providerId: ProviderId): AgentProviderAdapter {
    if (providerId === "fake") return this.fakeProvider;
    if (providerId === "codex" && this.codexProvider) {
      return this.codexProvider;
    }
    throw new RpcMethodError(-32030, `${providerId} provider is not configured.`);
  }

  private async startRun(
    input: Record<string, unknown>,
    context: RpcServerContext,
  ): Promise<unknown> {
    const parsed = rpcStartRunParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid run parameters",
      );
    }
    if (this.runs.size >= this.maxTrackedRuns) {
      throw new RpcMethodError(-32010, "Tracked run limit reached");
    }
    if (parsed.data.providerId === "codex") {
      const probe = await this.probeCodex();
      if (!probe.healthy || !this.codexProvider) {
        throw new RpcMethodError(
          -32030,
          "Configure and authenticate a standalone official Codex CLI before starting a Codex run.",
        );
      }
    }

    const workspace = this.store.getWorkspace(parsed.data.projectId);
    if (!workspace || workspace.trustState !== "trusted_write") {
      throw new RpcMethodError(
        -32020,
        "Select and explicitly trust a workspace before starting a command-capable run.",
      );
    }
    let canonicalWorkspace;
    try {
      canonicalWorkspace = canonicalizeWorkspaceRoot(workspace.canonicalPath);
    } catch (error) {
      throw new RpcMethodError(
        -32020,
        error instanceof Error ? error.message : "Workspace validation failed.",
      );
    }
    if (canonicalWorkspace.canonicalPath !== workspace.canonicalPath) {
      throw new RpcMethodError(-32020, "The trusted workspace identity changed.");
    }

    const runId = randomUUID();
    const taskId = randomUUID();
    const request: StartRunRequest = {
      task: {
        id: taskId,
        projectId: parsed.data.projectId,
        title:
          parsed.data.providerId === "codex"
            ? "Codex read-only repository task"
            : "Authenticated daemon foundation check",
        prompt: parsed.data.prompt,
        acceptanceCriteria: [
          "Emit schema-valid normalized events.",
          parsed.data.providerId === "codex"
            ? "Remain inside the explicit read-only provider sandbox."
            : "Stop at the human approval boundary.",
        ],
        createdAt: new Date().toISOString(),
      },
      runId,
      providerId: parsed.data.providerId,
      cwd: workspace.canonicalPath,
      billingMode:
        parsed.data.providerId === "codex" ? "subscription" : "mock",
      permissionProfile:
        parsed.data.providerId === "codex" ? "plan" : "workspace_write",
    };

    const run = this.createTrackedRun({
      runId,
      taskId,
      providerId: request.providerId,
      context,
      workspace,
      sequence: 0,
      status: "running",
      proposal: null,
    });
    try {
      await this.store.createRunWithExclusiveLease(request);
    } catch (error) {
      if (error instanceof WorkspaceLeaseConflictError) {
        throw new RpcMethodError(-32011, error.message);
      }
      throw error;
    }
    this.runs.set(runId, run);
    queueMicrotask(() => void this.streamRun(run, request));
    return rpcStartRunResultSchema.parse({ runId, taskId });
  }

  private async streamRun(
    run: TrackedRun,
    request: StartRunRequest,
  ): Promise<void> {
    let terminallyPersisted = false;
    try {
      for await (const event of this.providerFor(request.providerId).startRun(request)) {
        if (run.controller.signal.aborted) {
          return;
        }
        if (event.type === "approval.required") {
          if (request.providerId !== "fake") {
            throw new Error(
              "The read-only Codex adapter cannot emit executable proposals.",
            );
          }
          const parsedProposal = proposedActionSchema.safeParse(
            event.payload.proposal,
          );
          if (!parsedProposal.success) {
            throw new Error("Provider emitted an invalid approval proposal.");
          }
          run.proposal = await run.pipeline.recordProposal(
            parsedProposal.data,
            `provider:${request.providerId}`,
          );
          this.store.recordApprovalRequest(run.runId, run.proposal);
        }
        run.sequence = event.sequence;
        this.emit(run, event);
        if (event.type === "run.awaiting_approval") {
          run.status = "awaiting_approval";
          this.store.markRunAwaitingApproval(run.runId);
        } else if (event.type === "run.completed") {
          run.status = "completed";
          await this.store.finishRun(run.runId, "completed");
          terminallyPersisted = true;
        } else if (event.type === "run.failed") {
          run.status = "failed";
          await this.store.finishRun(run.runId, "failed");
          terminallyPersisted = true;
        } else if (event.type === "run.cancelled") {
          run.status = "cancelled";
          await this.store.finishRun(run.runId, "cancelled");
          terminallyPersisted = true;
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    } catch (error) {
      if (run.controller.signal.aborted) {
        return;
      }
      run.status = "failed";
      this.emit(
        run,
        normalizedRunEventSchema.parse({
          id: randomUUID(),
          runId: run.runId,
          taskId: run.taskId,
          providerId: run.providerId,
          sequence: run.sequence + 1,
          type: "run.failed",
          timestamp: new Date().toISOString(),
          payload: {
            detail:
              error instanceof Error ? error.message : "Unexpected run failure",
          },
        }),
      );
      if (!terminallyPersisted) {
        await this.store.finishRun(run.runId, "failed");
      }
    }
  }

  private async listRecentRuns(
    input: Record<string, unknown>,
    context: RpcServerContext,
  ) {
    const parsed = rpcListRecentRunsParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid recent run parameters",
      );
    }
    const snapshots = this.store.listRecentRuns(
      parsed.data.projectId,
      parsed.data.limit,
    );
    for (const snapshot of snapshots) {
      if (
        snapshot.status === "awaiting_approval" &&
        snapshot.providerId === "fake" &&
        snapshot.approval?.status === "pending"
      ) {
        await this.attachPendingRun(snapshot, context);
      }
    }
    return rpcListRecentRunsResultSchema.parse({ runs: snapshots });
  }

  private async attachPendingRun(
    snapshot: PersistedRunSnapshot,
    context: RpcServerContext,
  ): Promise<void> {
    const existing = this.runs.get(snapshot.runId);
    if (existing) {
      existing.context = context;
      return;
    }
    if (this.runs.size >= this.maxTrackedRuns || !snapshot.approval) {
      return;
    }
    const workspace = this.store.getWorkspace(snapshot.projectId);
    if (!workspace || workspace.trustState !== "trusted_write") {
      return;
    }
    const canonicalWorkspace = canonicalizeWorkspaceRoot(workspace.canonicalPath);
    if (canonicalWorkspace.canonicalPath !== workspace.canonicalPath) {
      return;
    }
    try {
      await this.store.renewRunLease(snapshot.runId);
    } catch (error) {
      if (error instanceof WorkspaceLeaseConflictError) {
        return;
      }
      throw error;
    }
    const run = this.createTrackedRun({
      runId: snapshot.runId,
      taskId: snapshot.taskId,
      providerId: snapshot.providerId,
      context,
      workspace,
      sequence: snapshot.events.at(-1)?.sequence ?? 0,
      status: "awaiting_approval",
      proposal: snapshot.approval.proposal,
    });
    this.runs.set(run.runId, run);
  }

  private createTrackedRun(input: {
    runId: string;
    taskId: string;
    providerId: ProviderId;
    context: RpcServerContext;
    workspace: WorkspaceDescriptor;
    sequence: number;
    status: RunStatus;
    proposal: ProposedAction | null;
  }): TrackedRun {
    let run: TrackedRun;
    const controller = new AbortController();
    const pipeline = new ProposeApprovePipeline(
      this.store.audit,
      new TerminalProposalExecutor({
        helperPath: this.ptyHostPath,
        canonicalWorkspaceRoot: input.workspace.canonicalPath,
        signal: controller.signal,
        onStarted: (executable, args) => {
          this.emitNew(run, "terminal.command.started", { executable, args });
        },
        onOutput: (output) => {
          this.emitNew(run, "terminal.output.delta", { output });
        },
        onCompleted: (result) => {
          this.emitNew(run, "terminal.command.completed", result);
        },
      }),
    );
    const proposal = input.proposal
      ? pipeline.restoreProposal(input.proposal)
      : null;
    run = {
      runId: input.runId,
      taskId: input.taskId,
      providerId: input.providerId,
      controller,
      context: input.context,
      workspace: input.workspace,
      pipeline,
      sequence: input.sequence,
      status: input.status,
      proposal,
      resolvingApproval: false,
    };
    return run;
  }

  private async resolveApproval(input: Record<string, unknown>) {
    const parsed = rpcResolveApprovalParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid approval resolution parameters",
      );
    }
    const run = this.runs.get(parsed.data.runId);
    if (!run || !run.proposal) {
      throw new RpcMethodError(-32012, "The pending approval was not found.");
    }
    if (run.status !== "awaiting_approval" || run.resolvingApproval) {
      throw new RpcMethodError(-32013, "The approval is no longer pending.");
    }
    if (JSON.stringify(run.proposal) !== JSON.stringify(parsed.data.proposal)) {
      throw new RpcMethodError(
        -32014,
        "The reviewed proposal differs from the recorded proposal.",
      );
    }

    run.resolvingApproval = true;
    const reviewerId = "local-user";
    try {
      if (parsed.data.decision === "denied") {
        await run.pipeline.deny(
          parsed.data.proposal,
          reviewerId,
          parsed.data.reason,
        );
        this.store.resolveApproval(
          run.proposal.id,
          "denied",
          reviewerId,
          parsed.data.reason,
        );
        this.emitNew(run, "approval.resolved", {
          proposalId: run.proposal.id,
          decision: "denied",
        });
        run.controller.abort();
        run.status = "cancelled";
        this.emitNew(run, "run.cancelled", {
          reason: "The proposed action was denied by the local user.",
        });
        await this.store.finishRun(run.runId, "cancelled");
        return rpcResolveApprovalResultSchema.parse({
          runId: run.runId,
          status: "denied",
          execution: null,
        });
      }

      this.store.resolveApproval(
        run.proposal.id,
        "approved",
        reviewerId,
        parsed.data.reason,
      );
      this.emitNew(run, "approval.resolved", {
        proposalId: run.proposal.id,
        decision: "approved",
      });
      const execution = await run.pipeline.approveAndExecute(
        parsed.data.proposal,
        reviewerId,
        parsed.data.reason,
      );
      run.status = execution.ok ? "completed" : "failed";
      this.emitNew(
        run,
        execution.ok ? "run.completed" : "run.failed",
        { detail: execution.message },
      );
      await this.store.finishRun(run.runId, run.status);
      return rpcResolveApprovalResultSchema.parse({
        runId: run.runId,
        status: run.status,
        execution,
      });
    } finally {
      run.resolvingApproval = false;
    }
  }

  private inspectWorkspace(input: Record<string, unknown>) {
    const parsed = rpcInspectWorkspaceParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid workspace inspection parameters",
      );
    }
    try {
      const inspected = canonicalizeWorkspaceRoot(parsed.data.path);
      const existing = this.store.getWorkspaceByPath(inspected.canonicalPath);
      return rpcWorkspaceResultSchema.parse({
        workspace:
          existing ?? {
            projectId: null,
            name: inspected.name,
            canonicalPath: inspected.canonicalPath,
            trustState: "untrusted",
            trustedAt: null,
          },
      });
    } catch (error) {
      throw this.workspaceRpcError(error);
    }
  }

  private async trustWorkspace(input: Record<string, unknown>) {
    const parsed = rpcTrustWorkspaceParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid workspace trust parameters",
      );
    }
    try {
      const inspected = canonicalizeWorkspaceRoot(parsed.data.path);
      const workspace = await this.store.trustWorkspace({
        canonicalPath: inspected.canonicalPath,
        name: parsed.data.name,
        trustState: parsed.data.trustState,
        actorId: "local-user",
      });
      return rpcWorkspaceResultSchema.parse({ workspace });
    } catch (error) {
      throw this.workspaceRpcError(error);
    }
  }

  private async revokeWorkspaceTrust(input: Record<string, unknown>) {
    const parsed = rpcRevokeWorkspaceTrustParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid workspace revocation parameters",
      );
    }
    try {
      const workspace = await this.store.revokeWorkspaceTrust(
        parsed.data.projectId,
        "local-user",
      );
      return rpcWorkspaceResultSchema.parse({ workspace });
    } catch (error) {
      throw this.workspaceRpcError(error);
    }
  }

  private async cancelRun(
    input: Record<string, unknown>,
  ): Promise<RpcCancelRunResult> {
    const parsed = rpcCancelRunParamsSchema.safeParse(input);
    if (!parsed.success) {
      throw new RpcMethodError(
        RPC_ERROR_CODES.invalidParams,
        "Invalid cancellation parameters",
      );
    }

    const run = this.runs.get(parsed.data.runId);
    if (!run) {
      return {
        runId: parsed.data.runId,
        cancelled: false,
        status: "not_found",
      };
    }
    if (["cancelled", "completed", "failed"].includes(run.status)) {
      return {
        runId: run.runId,
        cancelled: false,
        status: "already_terminal",
      };
    }

    if (run.proposal && run.status === "awaiting_approval") {
      try {
        await run.pipeline.deny(
          run.proposal,
          "local-user",
          "Run cancelled by the local user.",
        );
        this.store.resolveApproval(
          run.proposal.id,
          "denied",
          "local-user",
          "Run cancelled by the local user.",
        );
      } catch {
        // Emergency cancellation still proceeds if the review was resolved concurrently.
      }
    }
    run.controller.abort();
    await this.providerFor(run.providerId).cancelRun(run.runId);
    run.status = "cancelled";
    this.emit(
      run,
      normalizedRunEventSchema.parse({
        id: randomUUID(),
        runId: run.runId,
        taskId: run.taskId,
        providerId: run.providerId,
        sequence: run.sequence + 1,
        type: "run.cancelled",
        timestamp: new Date().toISOString(),
        payload: { reason: "Cancelled by the authenticated local client." },
      }),
    );
    await this.store.finishRun(run.runId, "cancelled");
    return { runId: run.runId, cancelled: true, status: "cancelled" };
  }

  private emit(run: TrackedRun, event: NormalizedRunEvent): void {
    run.sequence = event.sequence;
    this.store.appendRunEvent(event);
    run.context.notify("run.event", { event });
  }

  private emitNew(
    run: TrackedRun,
    type: NormalizedRunEvent["type"],
    payload: Record<string, unknown>,
  ): void {
    this.emit(
      run,
      normalizedRunEventSchema.parse({
        id: randomUUID(),
        runId: run.runId,
        taskId: run.taskId,
        providerId: run.providerId,
        sequence: run.sequence + 1,
        type,
        timestamp: new Date().toISOString(),
        payload,
      }),
    );
  }

  private workspaceRpcError(error: unknown): RpcMethodError {
    if (error instanceof WorkspaceLeaseConflictError) {
      return new RpcMethodError(-32011, error.message);
    }
    if (error instanceof WorkspaceSecurityError) {
      return new RpcMethodError(-32020, error.message);
    }
    return new RpcMethodError(
      -32021,
      error instanceof Error ? error.message : "Workspace operation failed.",
    );
  }
}
