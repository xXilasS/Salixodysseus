import type {
  ApprovalDecision,
  NormalizedRunEvent,
  ProviderProbe,
  PersistedRunSnapshot,
  ProviderId,
  ProposedAction,
  RpcCancelRunResult,
  RpcHealthResult,
  RpcResolveApprovalResult,
  RpcStartRunResult,
  WorkspaceDescriptor,
  WorkspaceTrustState,
} from "@odysseus/runtime-protocol";

export const runtimeIpcChannels = Object.freeze({
  getSnapshot: "runtime:get-snapshot",
  listRecentRuns: "runtime:list-recent-runs",
  startRun: "runtime:start-run",
  chooseCodexExecutable: "runtime:choose-codex-executable",
  clearCodexExecutable: "runtime:clear-codex-executable",
  cancelRun: "runtime:cancel-run",
  chooseWorkspace: "runtime:choose-workspace",
  trustWorkspace: "runtime:trust-workspace",
  revokeWorkspaceTrust: "runtime:revoke-workspace-trust",
  resolveApproval: "runtime:resolve-approval",
  event: "runtime:event",
  status: "runtime:status",
});

export type RuntimeConnectionStatus =
  | "starting"
  | "ready"
  | "error"
  | "stopped";

export interface RuntimeSnapshot {
  status: RuntimeConnectionStatus;
  health: RpcHealthResult | null;
  providers: ProviderProbe[];
  workspaces: WorkspaceDescriptor[];
  error: string | null;
}

export interface OdysseusRendererBridge {
  readonly platform: string;
  readonly version: string;
  readonly runtime: Readonly<{
    getSnapshot(): Promise<RuntimeSnapshot>;
    listRecentRuns(
      projectId?: string,
      limit?: number,
    ): Promise<PersistedRunSnapshot[]>;
    startRun(
      prompt: string,
      projectId: string,
      providerId: Extract<ProviderId, "fake" | "codex">,
    ): Promise<RpcStartRunResult>;
    chooseCodexExecutable(): Promise<ProviderProbe | null>;
    clearCodexExecutable(): Promise<true>;
    cancelRun(runId: string): Promise<RpcCancelRunResult>;
    chooseWorkspace(): Promise<WorkspaceDescriptor | null>;
    trustWorkspace(
      workspace: WorkspaceDescriptor,
      trustState: Exclude<WorkspaceTrustState, "untrusted">,
    ): Promise<WorkspaceDescriptor>;
    revokeWorkspaceTrust(projectId: string): Promise<WorkspaceDescriptor>;
    resolveApproval(
      runId: string,
      proposal: ProposedAction,
      decision: ApprovalDecision,
      reason: string,
    ): Promise<RpcResolveApprovalResult>;
    onEvent(listener: (event: NormalizedRunEvent) => void): () => void;
    onStatus(listener: (snapshot: RuntimeSnapshot) => void): () => void;
  }>;
}
