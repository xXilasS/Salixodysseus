import { resolve } from "node:path";

import {
  rpcCancelRunParamsSchema,
  rpcListRecentRunsParamsSchema,
  rpcResolveApprovalParamsSchema,
  rpcRevokeWorkspaceTrustParamsSchema,
  rpcStartRunParamsSchema,
  workspaceDescriptorSchema,
  workspaceTrustStateSchema,
} from "@odysseus/runtime-protocol";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  type IpcMainInvokeEvent,
} from "electron";

import { runtimeIpcChannels } from "./runtime-api.js";
import { RuntimeSupervisor } from "./runtime-supervisor.js";
import { secureWebPreferences } from "./security.js";

const trustedWebContents = new Set<number>();
let supervisor: RuntimeSupervisor | null = null;

function agentdEntrypoint(): string {
  if (app.isPackaged) {
    return resolve(process.resourcesPath, "agentd.cjs");
  }
  return resolve(app.getAppPath(), "../agentd/dist/agentd.cjs");
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!trustedWebContents.has(event.sender.id)) {
    throw new Error("Untrusted renderer attempted to access the local runtime.");
  }
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    show: false,
    backgroundColor: "#08111f",
    webPreferences: secureWebPreferences(MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY),
  });
  trustedWebContents.add(window.webContents.id);
  window.once("closed", () => trustedWebContents.delete(window.webContents.id));

  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, url) => {
    if (url !== window.webContents.getURL()) {
      event.preventDefault();
    }
  });
  window.once("ready-to-show", () => window.show());
  void window.loadURL(MAIN_WINDOW_WEBPACK_ENTRY);
  return window;
}

function registerRuntimeIpc(runtime: RuntimeSupervisor): void {
  ipcMain.handle(runtimeIpcChannels.getSnapshot, (event) => {
    assertTrustedSender(event);
    return runtime.getSnapshot();
  });
  ipcMain.handle(
    runtimeIpcChannels.listRecentRuns,
    async (event, projectId: unknown, limit: unknown) => {
      assertTrustedSender(event);
      const parsed = rpcListRecentRunsParamsSchema.safeParse({
        ...(projectId === undefined ? {} : { projectId }),
        ...(limit === undefined ? {} : { limit }),
      });
      if (!parsed.success) {
        throw new Error("Recent run request is invalid.");
      }
      return runtime.listRecentRuns(parsed.data.projectId, parsed.data.limit);
    },
  );
  ipcMain.handle(
    runtimeIpcChannels.startRun,
    async (
      event,
      prompt: unknown,
      projectId: unknown,
      providerId: unknown,
    ) => {
      assertTrustedSender(event);
      const parsed = rpcStartRunParamsSchema.safeParse({
        prompt,
        projectId,
        providerId,
      });
      if (!parsed.success) {
        throw new Error("Run prompt is invalid.");
      }
      return runtime.startRun(
        parsed.data.prompt,
        parsed.data.projectId,
        parsed.data.providerId,
      );
    },
  );
  ipcMain.handle(runtimeIpcChannels.chooseCodexExecutable, async (event) => {
    assertTrustedSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: "Select the standalone official Codex CLI executable",
      properties: ["openFile"],
      ...(process.platform === "win32"
        ? { filters: [{ name: "Codex executable", extensions: ["exe"] }] }
        : {}),
    };
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    const selected = result.filePaths[0];
    if (result.canceled || !selected) return null;
    return runtime.configureCodex(selected);
  });
  ipcMain.handle(runtimeIpcChannels.clearCodexExecutable, async (event) => {
    assertTrustedSender(event);
    return runtime.clearCodex();
  });
  ipcMain.handle(
    runtimeIpcChannels.cancelRun,
    async (event, runId: unknown) => {
      assertTrustedSender(event);
      const parsed = rpcCancelRunParamsSchema.safeParse({ runId });
      if (!parsed.success) {
        throw new Error("Run ID is invalid.");
      }
      return runtime.cancelRun(parsed.data.runId);
    },
  );
  ipcMain.handle(runtimeIpcChannels.chooseWorkspace, async (event) => {
    assertTrustedSender(event);
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = parent
      ? await dialog.showOpenDialog(parent, {
          title: "Select an Odysseus workspace",
          properties: ["openDirectory"],
        })
      : await dialog.showOpenDialog({
          title: "Select an Odysseus workspace",
          properties: ["openDirectory"],
        });
    const selected = result.filePaths[0];
    if (result.canceled || !selected) {
      return null;
    }
    return runtime.inspectWorkspace(selected);
  });
  ipcMain.handle(
    runtimeIpcChannels.trustWorkspace,
    async (event, workspaceInput: unknown, trustStateInput: unknown) => {
      assertTrustedSender(event);
      const workspace = workspaceDescriptorSchema.safeParse(workspaceInput);
      const trustState = workspaceTrustStateSchema.safeParse(trustStateInput);
      if (
        !workspace.success ||
        !trustState.success ||
        trustState.data === "untrusted"
      ) {
        throw new Error("Workspace trust request is invalid.");
      }
      return runtime.trustWorkspace(workspace.data, trustState.data);
    },
  );
  ipcMain.handle(
    runtimeIpcChannels.revokeWorkspaceTrust,
    async (event, projectId: unknown) => {
      assertTrustedSender(event);
      const parsed = rpcRevokeWorkspaceTrustParamsSchema.safeParse({ projectId });
      if (!parsed.success) {
        throw new Error("Workspace revocation request is invalid.");
      }
      return runtime.revokeWorkspaceTrust(parsed.data.projectId);
    },
  );
  ipcMain.handle(
    runtimeIpcChannels.resolveApproval,
    async (
      event,
      runId: unknown,
      proposal: unknown,
      decision: unknown,
      reason: unknown,
    ) => {
      assertTrustedSender(event);
      const parsed = rpcResolveApprovalParamsSchema.safeParse({
        runId,
        proposal,
        decision,
        reason,
      });
      if (!parsed.success) {
        throw new Error("Approval resolution request is invalid.");
      }
      return runtime.resolveApproval(
        parsed.data.runId,
        parsed.data.proposal,
        parsed.data.decision,
        parsed.data.reason,
      );
    },
  );

  runtime.onEvent((runEvent) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (trustedWebContents.has(window.webContents.id)) {
        window.webContents.send(runtimeIpcChannels.event, runEvent);
      }
    }
  });
  runtime.onStatus((snapshot) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (trustedWebContents.has(window.webContents.id)) {
        window.webContents.send(runtimeIpcChannels.status, snapshot);
      }
    }
  });
}

function removeRuntimeIpc(): void {
  ipcMain.removeHandler(runtimeIpcChannels.getSnapshot);
  ipcMain.removeHandler(runtimeIpcChannels.listRecentRuns);
  ipcMain.removeHandler(runtimeIpcChannels.startRun);
  ipcMain.removeHandler(runtimeIpcChannels.chooseCodexExecutable);
  ipcMain.removeHandler(runtimeIpcChannels.clearCodexExecutable);
  ipcMain.removeHandler(runtimeIpcChannels.cancelRun);
  ipcMain.removeHandler(runtimeIpcChannels.chooseWorkspace);
  ipcMain.removeHandler(runtimeIpcChannels.trustWorkspace);
  ipcMain.removeHandler(runtimeIpcChannels.revokeWorkspaceTrust);
  ipcMain.removeHandler(runtimeIpcChannels.resolveApproval);
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false),
  );

  supervisor = new RuntimeSupervisor(
    agentdEntrypoint(),
    resolve(app.getPath("userData"), "runtime.db"),
  );
  registerRuntimeIpc(supervisor);
  createWindow();
  void supervisor.start();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("before-quit", () => {
  removeRuntimeIpc();
  supervisor?.stop();
  supervisor = null;
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
