import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";

import type {
  ApprovalDecision,
  NormalizedRunEvent,
  PersistedRunSnapshot,
  ProviderProbe,
  WorkspaceDescriptor,
} from "@odysseus/runtime-protocol";

import "./app.css";
import {
  hasTerminalRunEvent,
  isTerminalRunPhase,
  latestValidProposal,
  nextActiveRunId,
  reconcileWorkspace,
  runPhase,
} from "./renderer-model.js";
import type { RuntimeSnapshot } from "./runtime-api.js";

const initialSnapshot: RuntimeSnapshot = {
  status: "starting",
  health: null,
  providers: [],
  workspaces: [],
  error: null,
};

function statusLabel(status: RuntimeSnapshot["status"]): string {
  switch (status) {
    case "ready":
      return "Authenticated pipe online";
    case "starting":
      return "Starting local daemon";
    case "error":
      return "Daemon unavailable";
    case "stopped":
      return "Daemon stopped";
  }
}

function App() {
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [providerId, setProviderId] = useState<"fake" | "codex">("fake");
  const [prompt, setPrompt] = useState(
    "Inspect the runtime and propose a harmless Node version check.",
  );
  const [events, setEvents] = useState<NormalizedRunEvent[]>([]);
  const [persistedRun, setPersistedRun] =
    useState<PersistedRunSnapshot | null>(null);
  const [recoveredHistory, setRecoveredHistory] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceDescriptor | null>(null);
  const [approvalReason, setApprovalReason] = useState(
    "I reviewed this exact read-only command and approve its execution.",
  );
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const eventsRef = useRef<NormalizedRunEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;
    void window.odysseus.runtime.getSnapshot().then((next) => {
      if (mounted) {
        setSnapshot(next);
        setWorkspace((current) =>
          reconcileWorkspace(current, next.workspaces),
        );
      }
    });
    const stopStatus = window.odysseus.runtime.onStatus((next) => {
      setSnapshot(next);
      setWorkspace((current) =>
        reconcileWorkspace(current, next.workspaces),
      );
    });
    const stopEvents = window.odysseus.runtime.onEvent((event) => {
      setEvents((current) => {
        if (current.some((candidate) => candidate.id === event.id)) {
          return current;
        }
        const next =
          current.length > 0 && current[0]?.runId !== event.runId
            ? [event]
            : [...current, event];
        eventsRef.current = next;
        return next;
      });
      setActiveRunId((current) => nextActiveRunId(current, event));
    });
    return () => {
      mounted = false;
      stopStatus();
      stopEvents();
    };
  }, []);

  useEffect(() => {
    if (snapshot.status !== "ready" || !workspace?.projectId) {
      return;
    }
    let cancelled = false;
    void window.odysseus.runtime
      .listRecentRuns(workspace.projectId, 20)
      .then((runs) => {
        if (cancelled) {
          return;
        }
        const latest = runs[0] ?? null;
        setPersistedRun(latest);
        eventsRef.current = latest?.events ?? [];
        setEvents(eventsRef.current);
        if (latest?.providerId === "fake" || latest?.providerId === "codex") {
          setProviderId(latest.providerId);
        }
        setRecoveredHistory(latest !== null);
        setActiveRunId(
          latest && ["running", "awaiting_approval"].includes(latest.status)
            ? latest.runId
            : null,
        );
      })
      .catch((historyError: unknown) => {
        if (!cancelled) {
          setError(
            historyError instanceof Error
              ? historyError.message
              : "Unable to recover local run history.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [snapshot.status, workspace?.projectId]);

  const proposal = useMemo(() => latestValidProposal(events), [events]);
  const phase = runPhase(events);
  const fakeProvider = snapshot.providers.find(
    (provider) => provider.providerId === "fake",
  );
  const codexProvider = snapshot.providers.find(
    (provider) => provider.providerId === "codex",
  );
  const selectedProvider = providerId === "codex" ? codexProvider : fakeProvider;
  const providerReady = selectedProvider?.healthy === true;
  const terminalPhase = isTerminalRunPhase(phase);
  const runIsActive = activeRunId !== null && !terminalPhase;
  const canCancel = runIsActive;
  const trustedForCommands =
    workspace?.trustState === "trusted_write" && workspace.projectId !== null;
  const terminalOutput = useMemo(
    () =>
      events
        .filter((event) => event.type === "terminal.output.delta")
        .map((event) =>
          typeof event.payload.output === "string" ? event.payload.output : "",
        )
        .join(""),
    [events],
  );
  const modelOutput = useMemo(() => {
    const completed = events
      .filter((event) => event.type === "model.message.completed")
      .map((event) =>
        typeof event.payload.text === "string" ? event.payload.text : "",
      )
      .filter(Boolean);
    if (completed.length > 0) {
      return completed.join("\n\n");
    }
    return events
      .filter((event) => event.type === "model.message.delta")
      .map((event) =>
        typeof event.payload.text === "string" ? event.payload.text : "",
      )
      .filter(Boolean)
      .join("\n");
  }, [events]);
  const approvalResolution = useMemo(() => {
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index];
      if (event?.type !== "approval.resolved") {
        continue;
      }
      const decision = event.payload.decision;
      if (decision === "approved" || decision === "denied") {
        return decision;
      }
    }
    return null;
  }, [events]);
  const persistedApproval =
    persistedRun && persistedRun.runId === proposal?.runId
      ? persistedRun.approval
      : null;
  const receiptDecision = persistedApproval?.status === "pending"
    ? approvalResolution
    : (persistedApproval?.status ?? approvalResolution);
  const startRun = async () => {
    if (
      snapshot.status !== "ready" ||
      !prompt.trim() ||
      !workspace?.projectId ||
      !trustedForCommands ||
      !providerReady
    ) {
      return;
    }
    setBusy(true);
    setError(null);
    eventsRef.current = [];
    setEvents([]);
    setPersistedRun(null);
    setRecoveredHistory(false);
    setActiveRunId(null);
    try {
      const run = await window.odysseus.runtime.startRun(
        prompt.trim(),
        workspace.projectId,
        providerId,
      );
      setActiveRunId((current) =>
        hasTerminalRunEvent(eventsRef.current, run.runId)
          ? null
          : (current ?? run.runId),
      );
    } catch (runError) {
      setError(
        runError instanceof Error ? runError.message : "Unable to start the run.",
      );
    } finally {
      setBusy(false);
    }
  };

  const replaceProviderProbe = (provider: ProviderProbe) => {
    setSnapshot((current) => ({
      ...current,
      providers: [
        ...current.providers.filter(
          (candidate) => candidate.providerId !== provider.providerId,
        ),
        provider,
      ],
    }));
  };

  const chooseCodexExecutable = async () => {
    setBusy(true);
    setError(null);
    try {
      const provider = await window.odysseus.runtime.chooseCodexExecutable();
      if (provider) {
        replaceProviderProbe(provider);
        setProviderId("codex");
      }
    } catch (providerError) {
      setError(
        providerError instanceof Error
          ? providerError.message
          : "Unable to configure the Codex CLI.",
      );
    } finally {
      setBusy(false);
    }
  };

  const clearCodexExecutable = async () => {
    setBusy(true);
    setError(null);
    try {
      await window.odysseus.runtime.clearCodexExecutable();
      setProviderId("fake");
    } catch (providerError) {
      setError(
        providerError instanceof Error
          ? providerError.message
          : "Unable to forget the configured Codex CLI.",
      );
    } finally {
      setBusy(false);
    }
  };

  const chooseWorkspace = async () => {
    setBusy(true);
    setError(null);
    try {
      const selected = await window.odysseus.runtime.chooseWorkspace();
      if (selected) {
        setWorkspace(selected);
      }
    } catch (workspaceError) {
      setError(
        workspaceError instanceof Error
          ? workspaceError.message
          : "Unable to inspect the workspace.",
      );
    } finally {
      setBusy(false);
    }
  };

  const trustWorkspace = async () => {
    if (!workspace) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setWorkspace(
        await window.odysseus.runtime.trustWorkspace(
          workspace,
          "trusted_write",
        ),
      );
    } catch (workspaceError) {
      setError(
        workspaceError instanceof Error
          ? workspaceError.message
          : "Unable to trust the workspace.",
      );
    } finally {
      setBusy(false);
    }
  };

  const revokeWorkspace = async () => {
    if (!workspace?.projectId) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      setWorkspace(
        await window.odysseus.runtime.revokeWorkspaceTrust(
          workspace.projectId,
        ),
      );
    } catch (workspaceError) {
      setError(
        workspaceError instanceof Error
          ? workspaceError.message
          : "Unable to revoke workspace trust.",
      );
    } finally {
      setBusy(false);
    }
  };

  const resolveApproval = async (decision: ApprovalDecision) => {
    if (!activeRunId || !proposal || !approvalReason.trim()) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await window.odysseus.runtime.resolveApproval(
        activeRunId,
        proposal,
        decision,
        approvalReason.trim(),
      );
      if (workspace?.projectId) {
        const runs = await window.odysseus.runtime.listRecentRuns(
          workspace.projectId,
          20,
        );
        const latest = runs.find((run) => run.runId === activeRunId) ?? null;
        if (latest) {
          setPersistedRun(latest);
          eventsRef.current = latest.events;
          setEvents(latest.events);
        }
      }
    } catch (approvalError) {
      setError(
        approvalError instanceof Error
          ? approvalError.message
          : "Unable to resolve the approval.",
      );
    } finally {
      setBusy(false);
    }
  };

  const cancelRun = async () => {
    if (!activeRunId) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await window.odysseus.runtime.cancelRun(activeRunId);
      setActiveRunId(null);
    } catch (cancelError) {
      setError(
        cancelError instanceof Error
          ? cancelError.message
          : "Unable to cancel the run.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div>
          <p className="eyebrow">ODYSSEUS UNIFIED AGENT RUNTIME</p>
          <h1>Local orchestration, with a human at the gate.</h1>
        </div>
        <div className={`runtime-pill ${snapshot.status}`}>
          <span className="pulse" aria-hidden="true" />
          {statusLabel(snapshot.status)}
        </div>
      </header>

      <section className="status-strip" aria-label="Runtime status">
        <article>
          <span>Desktop</span>
          <strong>Sandboxed</strong>
        </article>
        <article>
          <span>Daemon</span>
          <strong>
            {snapshot.health ? `PID ${snapshot.health.pid}` : "Connecting"}
          </strong>
        </article>
        <article>
          <span>Provider</span>
          <strong title={selectedProvider?.detail}>
            {providerId === "codex"
              ? `Codex ${codexProvider?.healthy ? "ready" : "setup required"}`
              : `Fake ${fakeProvider?.healthy ? "ready" : "pending"}`}
          </strong>
        </article>
        <article>
          <span>Workspace</span>
          <strong>{workspace?.trustState ?? "not selected"}</strong>
        </article>
      </section>

      <div className="workspace-grid">
        <section className="command-panel">
          <div className="section-heading">
            <div>
              <p className="kicker">
                {providerId === "codex" ? "READ-ONLY CODEX SLICE" : "SAFE VERTICAL SLICE"}
              </p>
              <h2>
                {providerId === "codex"
                  ? "Start an official Codex CLI run"
                  : "Start a mock agent run"}
              </h2>
            </div>
            <span className={`provider-badge ${providerId}`}>
              {providerId === "codex" ? "[CODEX]" : "[MOCK]"}
            </span>
          </div>
          <div className="provider-field">
            <span className="field-label">Execution provider</span>
            <div className="provider-switcher" role="group" aria-label="Execution provider">
              <button
                type="button"
                className={providerId === "fake" ? "selected" : ""}
                aria-pressed={providerId === "fake"}
                disabled={busy || canCancel}
                onClick={() => setProviderId("fake")}
              >
                <span>Deterministic fake</span>
                <strong>{fakeProvider?.healthy ? "Ready" : "Pending"}</strong>
              </button>
              <button
                type="button"
                className={providerId === "codex" ? "selected" : ""}
                aria-pressed={providerId === "codex"}
                disabled={busy || canCancel}
                onClick={() => setProviderId("codex")}
              >
                <span>Official Codex CLI</span>
                <strong>{codexProvider?.healthy ? "Ready" : "Setup required"}</strong>
              </button>
            </div>
          </div>
          {providerId === "codex" ? (
            <div className={`provider-setup ${codexProvider?.healthy ? "ready" : "attention"}`}>
              <div>
                <span>STANDALONE CLI</span>
                <strong>
                  {codexProvider?.healthy
                    ? codexProvider.version ?? "Authenticated"
                    : "Configuration required"}
                </strong>
                <p>{codexProvider?.detail ?? "Choose the official Codex executable."}</p>
                {codexProvider?.executablePath ? (
                  <code title={codexProvider.executablePath}>{codexProvider.executablePath}</code>
                ) : null}
              </div>
              <div className="provider-setup-actions">
                <button type="button" disabled={busy || canCancel} onClick={() => void chooseCodexExecutable()}>
                  Choose CLI
                </button>
                {codexProvider?.executablePath ? (
                  <button className="danger" type="button" disabled={busy || canCancel} onClick={() => void clearCodexExecutable()}>
                    Forget CLI
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <label htmlFor="run-prompt">Task prompt</label>
          <div className={`workspace-card ${workspace?.trustState ?? "untrusted"}`}>
            <div>
              <span>TRUSTED EXECUTION ROOT</span>
              <strong>{workspace?.name ?? "No workspace selected"}</strong>
              <p>{workspace?.canonicalPath ?? "Choose a local project directory."}</p>
            </div>
            <div className="workspace-actions">
              <button type="button" disabled={busy} onClick={() => void chooseWorkspace()}>
                Choose folder
              </button>
              {workspace && workspace.trustState === "untrusted" ? (
                <button className="primary" type="button" disabled={busy} onClick={() => void trustWorkspace()}>
                  Trust workspace
                </button>
              ) : null}
              {workspace?.trustState !== "untrusted" && workspace?.projectId ? (
                <button className="danger" type="button" disabled={busy || canCancel} onClick={() => void revokeWorkspace()}>
                  Revoke trust
                </button>
              ) : null}
            </div>
          </div>
          <textarea
            id="run-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            rows={6}
            maxLength={100_000}
          />
          <div className="actions">
            <button
              className="primary"
              type="button"
              disabled={
                busy ||
                runIsActive ||
                snapshot.status !== "ready" ||
                !prompt.trim() ||
                !trustedForCommands ||
                !providerReady
              }
              onClick={() => void startRun()}
            >
              {runIsActive
                ? providerId === "codex"
                  ? "Codex run in progress…"
                  : "Mock run in progress…"
                : busy
                  ? "Starting…"
                : providerId === "codex"
                  ? "Start read-only Codex run"
                  : "Start safe mock run"}
            </button>
            <button
              className="secondary"
              type="button"
              disabled={busy || !canCancel}
              onClick={() => void cancelRun()}
            >
              Cancel run
            </button>
          </div>
          <p
            className={`run-lifecycle ${runIsActive ? "active" : terminalPhase ? "terminal" : "ready"}`}
            role="status"
            aria-live="polite"
          >
            <span aria-hidden="true" />
            {runIsActive
              ? "Agent run active. Start is locked until completion or cancellation."
              : phase === "run.completed"
                ? "Run completed. Start is available again."
                : phase === "run.failed"
                  ? "Run stopped with an error."
                  : phase === "run.cancelled"
                    ? "Run cancelled."
                    : "Ready to start a run."}
          </p>
          {error ? <p className="error-message">{error}</p> : null}
          {snapshot.error ? (
            <p className="error-message">{snapshot.error}</p>
          ) : null}

          <div className="boundary-note">
            <strong>
              {providerId === "codex" ? "Codex safety boundary" : "Current safety boundary"}
            </strong>
            {providerId === "codex" ? (
              <p>
                Odysseus launches the selected official CLI directly with JSONL,
                ephemeral state, and an explicit read-only sandbox. Saved CLI
                sign-in is reused; API-key variables are not forwarded. Any
                reported file change fails the run closed.
              </p>
            ) : (
              <p>
                Commands require a canonical trusted root, an exclusive workspace
                lease, and approval of the exact recorded proposal. Execution and
                failure are written to a hash-chained local audit log.
              </p>
            )}
          </div>
        </section>

        <section className="activity-panel">
          <div className="section-heading compact">
            <div>
              <p className="kicker">NORMALIZED EVENT STREAM</p>
              <h2>Run activity</h2>
            </div>
            <span className="event-count">{events.length}</span>
          </div>
          <div className="timeline" aria-live="polite">
            {events.length === 0 ? (
              <div className="empty-state">
                Authenticated daemon events will appear here.
              </div>
            ) : (
              events.map((event) => (
                <article className="timeline-item" key={event.id}>
                  <span className="sequence">{event.sequence}</span>
                  <div>
                    <strong>{event.type}</strong>
                    <p>{event.providerId} · schema validated</p>
                  </div>
                </article>
              ))
            )}
          </div>
        </section>
      </div>

      {proposal && phase === "run.awaiting_approval" ? (
        <section className="approval-card" aria-label="Approval required">
          <div>
            <p className="kicker warning">HUMAN APPROVAL REQUIRED</p>
            <h2>{proposal.summary}</h2>
            <p className="approval-copy">
              Source: <strong>{proposal.source.toUpperCase()}</strong> · Action:{" "}
              <strong>{proposal.action}</strong> · Confidence:{" "}
              <strong>{Math.round(proposal.confidence * 100)}%</strong>
            </p>
            {proposal.action === "run_command" ? (
              <code>
                {proposal.params.executable} {proposal.params.args.join(" ")}
              </code>
            ) : null}
            <label className="approval-label" htmlFor="approval-reason">
              Review reason
            </label>
            <textarea
              id="approval-reason"
              value={approvalReason}
              onChange={(event) => setApprovalReason(event.target.value)}
              rows={2}
              maxLength={1_000}
            />
          </div>
          <div className="approval-actions">
            <button
              className="primary"
              type="button"
              disabled={busy || phase !== "run.awaiting_approval" || !approvalReason.trim()}
              onClick={() => void resolveApproval("approved")}
            >
              Approve exact command
            </button>
            <button
              className="danger"
              type="button"
              disabled={busy || phase !== "run.awaiting_approval" || !approvalReason.trim()}
              onClick={() => void resolveApproval("denied")}
            >
              Deny proposal
            </button>
          </div>
        </section>
      ) : null}

      {proposal && terminalPhase ? (
        <section className="receipt-card" aria-label="Recorded execution receipt">
          <div className="receipt-header">
            <div>
              <p className="kicker">RECORDED EXECUTION RECEIPT</p>
              <h2>{proposal.summary}</h2>
            </div>
            <div className="receipt-badges">
              {recoveredHistory ? <span>Recovered from local history</span> : null}
              <span className={receiptDecision === "denied" ? "denied" : "approved"}>
                {receiptDecision ?? phase}
              </span>
            </div>
          </div>
          <div className="receipt-grid">
            <div>
              <span>Provider / source</span>
              <strong>{proposal.providerId} / {proposal.source}</strong>
            </div>
            <div>
              <span>Final state</span>
              <strong>{persistedRun?.status ?? phase.replace("run.", "")}</strong>
            </div>
            <div>
              <span>Reviewed by</span>
              <strong>{persistedApproval?.reviewerId ?? "local-user"}</strong>
            </div>
            <div>
              <span>Review reason</span>
              <strong>{persistedApproval?.reviewReason ?? approvalReason}</strong>
            </div>
          </div>
          {proposal.action === "run_command" ? (
            <code>
              {proposal.params.executable} {proposal.params.args.join(" ")}
            </code>
          ) : null}
        </section>
      ) : null}

      {terminalOutput || events.some((event) => event.type === "terminal.command.started") ? (
        <section className="terminal-card" aria-label="Sanitized terminal output">
          <div className="terminal-header">
            <div>
              <p className="kicker">SANITIZED PTY STREAM</p>
              <h2>{providerId === "codex" ? "Read-only provider output" : "Approved command output"}</h2>
            </div>
            <span>{phase}</span>
          </div>
          <pre>{terminalOutput || "Command started…"}</pre>
        </section>
      ) : null}

      {modelOutput ? (
        <section className="model-card" aria-label="Provider response">
          <div className="terminal-header">
            <div>
              <p className="kicker">NORMALIZED MODEL RESPONSE</p>
              <h2>{providerId === "codex" ? "Codex response" : "Agent response"}</h2>
            </div>
            <span>{phase}</span>
          </div>
          <pre>{modelOutput}</pre>
        </section>
      ) : null}

      <footer>
        Electron {window.odysseus.version} · {window.odysseus.platform} · RPC v
        {snapshot.health?.protocolVersion ?? 1}
      </footer>
    </main>
  );
}

const container = document.getElementById("root");
if (!container) {
  throw new Error("Renderer root element was not found.");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
