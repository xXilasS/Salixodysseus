import type {
  ApprovalDecision,
  NormalizedRunEvent,
  PersistedRunSnapshot,
  ProviderId,
  ProposedAction,
  WorkspaceDescriptor,
  WorkspaceTrustState,
} from "@odysseus/runtime-protocol";
import { contextBridge, ipcRenderer } from "electron";

import {
  runtimeIpcChannels,
  type OdysseusRendererBridge,
  type RuntimeSnapshot,
} from "./runtime-api.js";

const bridge: OdysseusRendererBridge = Object.freeze({
  platform: process.platform,
  version: process.versions.electron,
  runtime: Object.freeze({
    getSnapshot: () => ipcRenderer.invoke(runtimeIpcChannels.getSnapshot),
    listRecentRuns: (projectId?: string, limit?: number) =>
      ipcRenderer.invoke(
        runtimeIpcChannels.listRecentRuns,
        projectId,
        limit,
      ) as Promise<PersistedRunSnapshot[]>,
    startRun: (
      prompt: string,
      projectId: string,
      providerId: Extract<ProviderId, "fake" | "codex">,
    ) =>
      ipcRenderer.invoke(
        runtimeIpcChannels.startRun,
        prompt,
        projectId,
        providerId,
      ),
    chooseCodexExecutable: () =>
      ipcRenderer.invoke(runtimeIpcChannels.chooseCodexExecutable),
    clearCodexExecutable: () =>
      ipcRenderer.invoke(runtimeIpcChannels.clearCodexExecutable),
    cancelRun: (runId: string) =>
      ipcRenderer.invoke(runtimeIpcChannels.cancelRun, runId),
    chooseWorkspace: () =>
      ipcRenderer.invoke(runtimeIpcChannels.chooseWorkspace),
    trustWorkspace: (
      workspace: WorkspaceDescriptor,
      trustState: Exclude<WorkspaceTrustState, "untrusted">,
    ) =>
      ipcRenderer.invoke(
        runtimeIpcChannels.trustWorkspace,
        workspace,
        trustState,
      ),
    revokeWorkspaceTrust: (projectId: string) =>
      ipcRenderer.invoke(runtimeIpcChannels.revokeWorkspaceTrust, projectId),
    resolveApproval: (
      runId: string,
      proposal: ProposedAction,
      decision: ApprovalDecision,
      reason: string,
    ) =>
      ipcRenderer.invoke(
        runtimeIpcChannels.resolveApproval,
        runId,
        proposal,
        decision,
        reason,
      ),
    onEvent: (listener: (event: NormalizedRunEvent) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, runEvent: unknown) => {
        listener(runEvent as NormalizedRunEvent);
      };
      ipcRenderer.on(runtimeIpcChannels.event, handler);
      return () => ipcRenderer.removeListener(runtimeIpcChannels.event, handler);
    },
    onStatus: (listener: (snapshot: RuntimeSnapshot) => void) => {
      const handler = (_event: Electron.IpcRendererEvent, snapshot: unknown) => {
        listener(snapshot as RuntimeSnapshot);
      };
      ipcRenderer.on(runtimeIpcChannels.status, handler);
      return () => ipcRenderer.removeListener(runtimeIpcChannels.status, handler);
    },
  }),
});

contextBridge.exposeInMainWorld("odysseus", bridge);
