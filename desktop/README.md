# Odysseus desktop runtime

This workspace contains the additive desktop and local runtime foundation from
the Unified Agent Runtime roadmap.

## Current slice

- Versioned Zod domain and event contracts.
- Propose, approve, execute, and audit pipeline.
- Deterministic, clearly labeled fake provider.
- Initial Drizzle runtime schema and SQL migration.
- Minimal agent daemon development entry point.
- Sandboxed Electron shell with a deliberately narrow preload bridge.
- Per-launch authenticated JSON-RPC over a Windows named pipe or Unix socket.
- Separate packaged daemon process with credential-stripped inheritance.
- Interactive `[MOCK]` run streaming through the approval boundary and
  cancellation, followed by exact human-approved execution in a disposable PTY
  helper.
- Durable run, event, approval, decision, and sanitized-output rehydration from
  SQLite after desktop or daemon restart.
- Completed execution receipts and pending-approval recovery in the renderer.
- Read-only official Codex CLI execution through `codex exec --json`, with
  installation/version/login probing, explicit standalone-executable setup,
  bounded JSONL normalization, process-tree cancellation, and fail-closed
  file-change detection.
- Manual Fake/Codex selection and readiness controls in the desktop. Codex is
  enabled only when the configured official CLI confirms saved authentication.

No real provider account is required for the fake slice. Real Codex runs reuse
the user's provider-owned CLI sign-in and never copy its credentials.

## Commands

From this directory:

~~~powershell
pnpm install
pnpm typecheck
pnpm test
pnpm dev:agentd
pnpm start:desktop
pnpm --filter @odysseus/desktop package
~~~

Codex tasks are intentionally limited to ephemeral, structured, read-only
execution. The native interactive terminal, write approvals, diff review,
resume, and scoped-tool bridge remain future slices. Provider credentials are
never copied into runtime storage. The runtime database currently pins Drizzle
1.0 RC because that is the release line exposing its `node:sqlite` driver; keep
the version exact until the driver reaches a stable release.
