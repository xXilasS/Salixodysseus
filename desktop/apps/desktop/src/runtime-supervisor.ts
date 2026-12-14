import { spawn, type ChildProcess } from "node:child_process";
import { dirname, resolve } from "node:path";

import {
  rpcCancelRunResultSchema,
  rpcClearCodexResultSchema,
  rpcConfigureCodexResultSchema,
  rpcHealthResultSchema,
  rpcInspectWorkspaceParamsSchema,
  rpcListRecentRunsResultSchema,
  rpcProviderListResultSchema,
  rpcResolveApprovalResultSchema,
  rpcRunEventNotificationSchema,
  rpcStartRunResultSchema,
  rpcWorkspaceListResultSchema,
  rpcWorkspaceResultSchema,
  type ApprovalDecision,
  type NormalizedRunEvent,
  type PersistedRunSnapshot,
  type ProviderId,
  type ProviderProbe,
  type ProposedAction,
  type RpcCancelRunResult,
  type RpcResolveApprovalResult,
  type RpcStartRunResult,
  type WorkspaceDescriptor,
  type WorkspaceTrustState,
} from "@odysseus/runtime-protocol";
import {
  createRpcEndpoint,
  generateRpcToken,
  LocalRpcClient,
} from "@odysseus/runtime-rpc";

import type { RuntimeSnapshot } from "./runtime-api.js";

const CHILD_ENV_ALLOWLIST = [
  "APPDATA",
  "ComSpec",
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "Path",
  "PATH",
  "PATHEXT",
  "SystemDrive",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "windir",
  "XDG_CONFIG_HOME",
] as const;

export function createDaemonEnvironment(
  source: NodeJS.ProcessEnv,
  endpoint: string,
  token: string,
  runtimePaths?: {
    databasePath: string;
    migrationsPath: string;
    ptyHostPath: string;
  },
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of CHILD_ENV_ALLOWLIST) {
    if (source[name] !== undefined) {
      environment[name] = source[name];
    }
  }
  environment.ELECTRON_RUN_AS_NODE = "1";
  environment.ODYSSEUS_AGENTD_ENDPOINT = endpoint;
  environment.ODYSSEUS_AGENTD_TOKEN = token;
  if (runtimePaths) {
    environment.ODYSSEUS_RUNTIME_DB_PATH = runtimePaths.databasePath;
    environment.ODYSSEUS_MIGRATIONS_PATH = runtimePaths.migrationsPath;
    environment.ODYSSEUS_PTY_HOST_PATH = runtimePaths.ptyHostPath;
  }
  return environment;
}

export class RuntimeSupervisor {
  private readonly agentdPath: string;
  private child: ChildProcess | null = null;
  private client: LocalRpcClient | null = null;
  private stopping = false;
  private snapshot: RuntimeSnapshot = {
    status: "stopped",
    health: null,
    providers: [],
    workspaces: [],
    error: null,
  };
  private readonly eventListeners = new Set<
    (event: NormalizedRunEvent) => void
  >();
  private readonly statusListeners = new Set<
    (snapshot: RuntimeSnapshot) => void
  >();

  constructor(
    agentdPath: string,
    private readonly databasePath: string,
  ) {
    this.agentdPath = agentdPath;
  }

  getSnapshot(): RuntimeSnapshot {
    return {
      ...this.snapshot,
      providers: [...this.snapshot.providers],
      workspaces: [...this.snapshot.workspaces],
    };
  }

  onEvent(listener: (event: NormalizedRunEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  onStatus(listener: (snapshot: RuntimeSnapshot) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  async start(): Promise<void> {
    if (this.child || this.client) {
      throw new Error("Runtime supervisor is already started.");
    }

    this.stopping = false;
    this.updateSnapshot({
      status: "starting",
      health: null,
      providers: [],
      workspaces: [],
      error: null,
    });

    const endpoint = createRpcEndpoint();
    const token = generateRpcToken();
    const resourceRoot = dirname(this.agentdPath);
    const child = spawn(process.execPath, [this.agentdPath, "--serve"], {
      env: createDaemonEnvironment(process.env, endpoint, token, {
        databasePath: this.databasePath,
        migrationsPath: resolve(resourceRoot, "drizzle"),
        ptyHostPath: resolve(resourceRoot, "pty-host.cjs"),
      }),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    this.child = child;

    let spawnError: Error | null = null;
    child.once("error", (error) => {
      spawnError = error;
    });
    child.stdout?.on("data", () => {
      // Consume the readiness stream without forwarding internal details.
    });
    child.stderr?.on("data", () => {
      // Avoid a blocked pipe. Sensitive child output is never sent to the UI.
    });
    child.once("exit", (code) => {
      if (this.child === child) {
        this.child = null;
      }
      if (!this.stopping && this.snapshot.status !== "error") {
        this.client?.close();
        this.client = null;
        this.updateSnapshot({
          status: "error",
          health: null,
          providers: [],
          workspaces: [],
          error: `Local agent daemon exited unexpectedly (${code ?? "unknown"}).`,
        });
      }
    });

    const client = new LocalRpcClient({
      endpoint,
      token,
      requestTimeoutMs: 15_000,
    });
    this.client = client;
    client.onNotification((notification) => {
      const parsed = rpcRunEventNotificationSchema.safeParse(notification);
      if (!parsed.success) {
        return;
      }
      for (const listener of this.eventListeners) {
        listener(parsed.data.params.event);
      }
    });

    try {
      await this.connectWithRetry(client, child, () => spawnError);
      const [health, inventory, workspaceInventory] = await Promise.all([
        client.request("health.check", {}, rpcHealthResultSchema),
        client.request("providers.list", {}, rpcProviderListResultSchema),
        client.request("workspaces.list", {}, rpcWorkspaceListResultSchema),
      ]);
      this.updateSnapshot({
        status: "ready",
        health,
        providers: inventory.providers,
        workspaces: workspaceInventory.workspaces,
        error: null,
      });
    } catch (error) {
      client.close();
      this.client = null;
      child.kill();
      this.updateSnapshot({
        status: "error",
        health: null,
        providers: [],
        workspaces: [],
        error:
          error instanceof Error
            ? error.message
            : "Unable to start the local agent daemon.",
      });
    }
  }

  startRun(
    prompt: string,
    projectId: string,
    providerId: Extract<ProviderId, "fake" | "codex">,
  ): Promise<RpcStartRunResult> {
    return this.readyClient().request(
      "runs.start",
      { prompt, projectId, providerId },
      rpcStartRunResultSchema,
    );
  }

  async configureCodex(executablePath: string): Promise<ProviderProbe> {
    const result = await this.readyClient().request(
      "providers.codex.configure",
      { executablePath },
      rpcConfigureCodexResultSchema,
    );
    await this.refreshProviders();
    return result.provider;
  }

  async clearCodex(): Promise<true> {
    const result = await this.readyClient().request(
      "providers.codex.clear",
      {},
      rpcClearCodexResultSchema,
    );
    await this.refreshProviders();
    return result.cleared;
  }

  async listRecentRuns(
    projectId?: string,
    limit = 20,
  ): Promise<PersistedRunSnapshot[]> {
    const result = await this.readyClient().request(
      "runs.recent",
      { ...(projectId ? { projectId } : {}), limit },
      rpcListRecentRunsResultSchema,
    );
    return result.runs;
  }

  async inspectWorkspace(path: string): Promise<WorkspaceDescriptor> {
    const params = rpcInspectWorkspaceParamsSchema.parse({ path });
    const result = await this.readyClient().request(
      "workspaces.inspect",
      params,
      rpcWorkspaceResultSchema,
    );
    return result.workspace;
  }

  async trustWorkspace(
    workspace: WorkspaceDescriptor,
    trustState: Exclude<WorkspaceTrustState, "untrusted">,
  ): Promise<WorkspaceDescriptor> {
    const result = await this.readyClient().request(
      "workspaces.trust",
      {
        path: workspace.canonicalPath,
        name: workspace.name,
        trustState,
      },
      rpcWorkspaceResultSchema,
    );
    await this.refreshWorkspaces();
    return result.workspace;
  }

  async revokeWorkspaceTrust(projectId: string): Promise<WorkspaceDescriptor> {
    const result = await this.readyClient().request(
      "workspaces.revoke",
      { projectId },
      rpcWorkspaceResultSchema,
    );
    await this.refreshWorkspaces();
    return result.workspace;
  }

  resolveApproval(
    runId: string,
    proposal: ProposedAction,
    decision: ApprovalDecision,
    reason: string,
  ): Promise<RpcResolveApprovalResult> {
    return this.readyClient().request(
      "approvals.resolve",
      { runId, proposal, decision, reason },
      rpcResolveApprovalResultSchema,
    );
  }

  cancelRun(runId: string): Promise<RpcCancelRunResult> {
    return this.readyClient().request(
      "runs.cancel",
      { runId },
      rpcCancelRunResultSchema,
    );
  }

  stop(): void {
    this.stopping = true;
    this.client?.close();
    this.client = null;
    if (this.child && this.child.exitCode === null) {
      this.child.kill();
    }
    this.child = null;
    this.updateSnapshot({
      status: "stopped",
      health: null,
      providers: [],
      workspaces: [],
      error: null,
    });
  }

  private readyClient(): LocalRpcClient {
    if (this.snapshot.status !== "ready" || !this.client) {
      throw new Error("Local agent daemon is not ready.");
    }
    return this.client;
  }

  private async refreshWorkspaces(): Promise<void> {
    const inventory = await this.readyClient().request(
      "workspaces.list",
      {},
      rpcWorkspaceListResultSchema,
    );
    this.updateSnapshot({
      ...this.snapshot,
      workspaces: inventory.workspaces,
    });
  }

  private async refreshProviders(): Promise<void> {
    const inventory = await this.readyClient().request(
      "providers.list",
      {},
      rpcProviderListResultSchema,
    );
    this.updateSnapshot({
      ...this.snapshot,
      providers: inventory.providers,
    });
  }

  private async connectWithRetry(
    client: LocalRpcClient,
    child: ChildProcess,
    spawnError: () => Error | null,
  ): Promise<void> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const childError = spawnError();
      if (childError) {
        throw childError;
      }
      if (child.exitCode !== null) {
        throw new Error("Local agent daemon exited during startup.");
      }
      try {
        await client.connect();
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error("Connection failed.");
        await new Promise<void>((resolve) => setTimeout(resolve, 100));
      }
    }
    throw lastError ?? new Error("Timed out connecting to the local agent daemon.");
  }

  private updateSnapshot(snapshot: RuntimeSnapshot): void {
    this.snapshot = snapshot;
    const copy = this.getSnapshot();
    for (const listener of this.statusListeners) {
      listener(copy);
    }
  }
}
