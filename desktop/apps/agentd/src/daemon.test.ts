import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  rpcHealthResultSchema,
  rpcClearCodexResultSchema,
  rpcConfigureCodexResultSchema,
  rpcListRecentRunsResultSchema,
  rpcProviderListResultSchema,
  rpcResolveApprovalResultSchema,
  rpcRunEventNotificationSchema,
  rpcStartRunResultSchema,
  rpcWorkspaceResultSchema,
  type NormalizedRunEvent,
} from "@odysseus/runtime-protocol";
import {
  createRpcEndpoint,
  generateRpcToken,
  LocalRpcClient,
  RPC_ERROR_CODES,
  RpcRemoteError,
} from "@odysseus/runtime-rpc";
import { describe, expect, it } from "vitest";

import { AgentDaemon } from "./daemon.js";

function waitForEvent(
  events: NormalizedRunEvent[],
  subscribe: (listener: (event: NormalizedRunEvent) => void) => () => void,
  type: NormalizedRunEvent["type"],
): Promise<NormalizedRunEvent> {
  const existing = events.find((event) => event.type === type);
  if (existing) {
    return Promise.resolve(existing);
  }

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      unsubscribe();
      reject(new Error(`Timed out waiting for ${type}`));
    }, 10_000);
    const unsubscribe = subscribe((event) => {
      if (event.type === type) {
        clearTimeout(timeout);
        unsubscribe();
        resolve(event);
      }
    });
  });
}

describe("agent daemon RPC surface", () => {
  const ptyHostPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../dist/pty-host.cjs",
  );
  const migrationsPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../packages/db/drizzle",
  );

  it("stops at approval, then executes the exact approved command", async () => {
    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const daemon = new AgentDaemon({
      endpoint,
      token,
      ptyHostPath,
      migrationsPath,
    });
    const client = new LocalRpcClient({ endpoint, token });
    const events: NormalizedRunEvent[] = [];
    const eventListeners = new Set<(event: NormalizedRunEvent) => void>();
    const subscribe = (listener: (event: NormalizedRunEvent) => void) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    };
    client.onNotification((message) => {
      const parsed = rpcRunEventNotificationSchema.safeParse(message);
      if (parsed.success) {
        events.push(parsed.data.params.event);
        for (const listener of eventListeners) {
          listener(parsed.data.params.event);
        }
      }
    });

    await daemon.start();
    try {
      await client.connect();
      const health = await client.request(
        "health.check",
        {},
        rpcHealthResultSchema,
      );
      expect(health.protocolVersion).toBe(1);

      const inventory = await client.request(
        "providers.list",
        {},
        rpcProviderListResultSchema,
      );
      expect(inventory.providers).toHaveLength(2);
      expect(
        inventory.providers.find((provider) => provider.providerId === "fake")
          ?.billingModes,
      ).toEqual(["mock"]);
      expect(
        inventory.providers.find((provider) => provider.providerId === "codex"),
      ).toBeDefined();

      const trusted = await client.request(
        "workspaces.trust",
        {
          path: process.cwd(),
          name: "Agentd test workspace",
          trustState: "trusted_write",
        },
        rpcWorkspaceResultSchema,
      );
      expect(trusted.workspace.trustState).toBe("trusted_write");
      expect(trusted.workspace.projectId).not.toBeNull();

      const run = await client.request(
        "runs.start",
        {
          prompt: "Propose a harmless version check",
          projectId: trusted.workspace.projectId,
        },
        rpcStartRunResultSchema,
      );
      const awaiting = await waitForEvent(
        events,
        subscribe,
        "run.awaiting_approval",
      );
      expect(awaiting.runId).toBe(run.runId);
      expect(events.map((event) => event.type)).toContain("approval.required");
      expect(events.map((event) => event.type)).not.toContain(
        "terminal.command.started",
      );
      expect(events.map((event) => event.type)).not.toContain("run.completed");

      const proposalEvent = events.find(
        (event) => event.type === "approval.required",
      );
      expect(proposalEvent).toBeDefined();
      const approved = await client.request(
        "approvals.resolve",
        {
          runId: run.runId,
          proposal: proposalEvent?.payload.proposal,
          decision: "approved",
          reason: "Reviewed deterministic read-only test command.",
        },
        rpcResolveApprovalResultSchema,
      );
      expect(approved.status).toBe("completed");
      await expect(
        waitForEvent(events, subscribe, "terminal.command.completed"),
      ).resolves.toMatchObject({ runId: run.runId });
      await expect(
        waitForEvent(events, subscribe, "run.completed"),
      ).resolves.toMatchObject({ runId: run.runId });
      expect(
        events
          .filter((event) => event.type === "terminal.output.delta")
          .map((event) => event.payload.output)
          .join(""),
      ).toMatch(/v\d+\.\d+\.\d+/);
    } finally {
      client.close();
      await daemon.stop();
    }
  });

  it("persists an explicit Codex executable but blocks runs until CLI authentication is healthy", async () => {
    const directory = mkdtempSync(join(tmpdir(), "odysseus-codex-config-"));
    const executablePath = join(
      directory,
      process.platform === "win32" ? "codex-test.exe" : "codex-test",
    );
    copyFileSync(process.execPath, executablePath);
    if (process.platform === "win32") {
      for (const companion of [
        "codex-code-mode-host.exe",
        "codex-command-runner.exe",
        "codex-windows-sandbox-setup.exe",
      ]) {
        copyFileSync(process.execPath, join(directory, companion));
      }
    } else {
      chmodSync(executablePath, 0o755);
    }

    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const daemon = new AgentDaemon({
      endpoint,
      token,
      databasePath: join(directory, "runtime.db"),
      ptyHostPath,
      migrationsPath,
    });
    const client = new LocalRpcClient({ endpoint, token });
    await daemon.start();

    try {
      await client.connect();
      const configured = await client.request(
        "providers.codex.configure",
        { executablePath },
        rpcConfigureCodexResultSchema,
      );
      expect(configured.provider).toMatchObject({
        providerId: "codex",
        installed: true,
        healthy: false,
      });
      expect(configured.provider.executablePath).toBe(executablePath);
      expect(configured.provider.version).toMatch(/^v\d+/);

      await expect(
        client.request(
          "runs.start",
          {
            prompt: "Inspect without mutation.",
            projectId: randomUUID(),
            providerId: "codex",
          },
          rpcStartRunResultSchema,
        ),
      ).rejects.toMatchObject({ code: -32030 });

      await expect(
        client.request(
          "providers.codex.clear",
          {},
          rpcClearCodexResultSchema,
        ),
      ).resolves.toEqual({ cleared: true });
    } finally {
      client.close();
      await daemon.stop();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rehydrates a pending approval from SQLite and preserves exact execution binding", async () => {
    const directory = mkdtempSync(join(tmpdir(), "odysseus-daemon-recovery-"));
    const databasePath = join(directory, "runtime.db");
    const firstEndpoint = createRpcEndpoint(randomUUID());
    const firstToken = generateRpcToken();
    const firstDaemon = new AgentDaemon({
      endpoint: firstEndpoint,
      token: firstToken,
      databasePath,
      ptyHostPath,
      migrationsPath,
    });
    const firstClient = new LocalRpcClient({
      endpoint: firstEndpoint,
      token: firstToken,
    });
    const firstEvents: NormalizedRunEvent[] = [];
    const firstListeners = new Set<(event: NormalizedRunEvent) => void>();
    firstClient.onNotification((message) => {
      const parsed = rpcRunEventNotificationSchema.safeParse(message);
      if (parsed.success) {
        firstEvents.push(parsed.data.params.event);
        for (const listener of firstListeners) {
          listener(parsed.data.params.event);
        }
      }
    });

    let secondDaemon: AgentDaemon | null = null;
    let secondClient: LocalRpcClient | null = null;
    let firstStopped = false;
    try {
      await firstDaemon.start();
      await firstClient.connect();
      const trusted = await firstClient.request(
        "workspaces.trust",
        {
          path: process.cwd(),
          name: "Recovered agentd workspace",
          trustState: "trusted_write",
        },
        rpcWorkspaceResultSchema,
      );
      const started = await firstClient.request(
        "runs.start",
        {
          prompt: "Persist this approval across a daemon restart.",
          projectId: trusted.workspace.projectId,
        },
        rpcStartRunResultSchema,
      );
      await waitForEvent(
        firstEvents,
        (listener) => {
          firstListeners.add(listener);
          return () => firstListeners.delete(listener);
        },
        "run.awaiting_approval",
      );
      firstClient.close();
      await firstDaemon.stop();
      firstStopped = true;

      const secondEndpoint = createRpcEndpoint(randomUUID());
      const secondToken = generateRpcToken();
      secondDaemon = new AgentDaemon({
        endpoint: secondEndpoint,
        token: secondToken,
        databasePath,
        ptyHostPath,
        migrationsPath,
      });
      secondClient = new LocalRpcClient({
        endpoint: secondEndpoint,
        token: secondToken,
      });
      const recoveredEvents: NormalizedRunEvent[] = [];
      const recoveredListeners = new Set<
        (event: NormalizedRunEvent) => void
      >();
      secondClient.onNotification((message) => {
        const parsed = rpcRunEventNotificationSchema.safeParse(message);
        if (parsed.success) {
          recoveredEvents.push(parsed.data.params.event);
          for (const listener of recoveredListeners) {
            listener(parsed.data.params.event);
          }
        }
      });
      await secondDaemon.start();
      await secondClient.connect();
      const history = await secondClient.request(
        "runs.recent",
        { projectId: trusted.workspace.projectId, limit: 20 },
        rpcListRecentRunsResultSchema,
      );
      const recovered = history.runs[0];
      expect(recovered).toMatchObject({
        runId: started.runId,
        status: "awaiting_approval",
        approval: { status: "pending" },
      });
      if (!recovered?.approval) {
        throw new Error("Pending approval was not rehydrated.");
      }

      const approved = await secondClient.request(
        "approvals.resolve",
        {
          runId: recovered.runId,
          proposal: recovered.approval.proposal,
          decision: "approved",
          reason: "Exact recovered command reviewed after restart.",
        },
        rpcResolveApprovalResultSchema,
      );
      expect(approved.status).toBe("completed");
      await expect(
        waitForEvent(
          recoveredEvents,
          (listener) => {
            recoveredListeners.add(listener);
            return () => recoveredListeners.delete(listener);
          },
          "run.completed",
        ),
      ).resolves.toMatchObject({ runId: started.runId });
      expect(recoveredEvents[0]?.sequence).toBeGreaterThan(
        recovered.events.at(-1)?.sequence ?? 0,
      );
    } finally {
      firstClient.close();
      if (!firstStopped) {
        await firstDaemon.stop();
      }
      secondClient?.close();
      if (secondDaemon) {
        await secondDaemon.stop();
      }
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("rejects malformed run input and unknown methods", async () => {
    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const daemon = new AgentDaemon({
      endpoint,
      token,
      ptyHostPath,
      migrationsPath,
    });
    const client = new LocalRpcClient({ endpoint, token });
    await daemon.start();

    try {
      await client.connect();
      await expect(
        client.request(
          "runs.start",
          { prompt: "", cwd: "" },
          rpcStartRunResultSchema,
        ),
      ).rejects.toMatchObject({ code: RPC_ERROR_CODES.invalidParams });
      await expect(
        client.request("danger.execute", {}, rpcStartRunResultSchema),
      ).rejects.toBeInstanceOf(RpcRemoteError);
      await expect(
        client.request("danger.execute", {}, rpcStartRunResultSchema),
      ).rejects.toMatchObject({ code: RPC_ERROR_CODES.methodNotFound });
    } finally {
      client.close();
      await daemon.stop();
    }
  });
});
