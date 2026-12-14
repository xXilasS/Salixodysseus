# Odysseus Unified Agent Runtime

Product, architecture, security, and delivery roadmap

Status: in implementation — Phase 1 vertical slice  
Planning horizon: 28 weeks to a production-ready 1.0  
Assumed team: three full-time engineers, with part-time design, QA, security, and legal support  
Primary platform for the first alpha: Windows 11  
Target platforms for 1.0: Windows, macOS, and Linux

Implementation checkpoint (2026-08-23):

- Completed: sandboxed Electron shell, authenticated per-launch local RPC,
  deterministic fake provider, SQLite migrations, explicit project trust,
  exclusive workspace leases, exact propose/approve/execute binding,
  hash-chained audits, sanitized bounded PTY streaming, process-tree
  cancellation, packaged Windows launch, and a visible approved-command smoke
  test. Durable SQLite run/event/approval rehydration now survives daemon and
  UI restart, including exact pending-proposal restoration and lease renewal.
  The completed-run UI renders a review receipt instead of a stale approval
  dialog. The first real Codex adapter is also live: the user explicitly
  selects a standalone official executable, agentd verifies its saved login,
  and read-only `codex exec --json --ephemeral` tasks stream through bounded,
  schema-validated normalization. API-key variables are stripped, provider
  credentials remain provider-owned, cancellation kills the process tree, and
  any reported file change fails the run closed.
- Remaining for the Phase 1 exit gate: the full xterm.js terminal surface,
  fake edit/diff scenarios, and automated renderer IPC escape tests in the
  packaged application.

## 1. Executive decision

Build this as a local-first orchestration product around the official Codex,
Claude Code, and Gemini CLIs. Odysseus will not imitate their private APIs,
extract provider credentials, pool subscriptions, or pretend to be one of the
providers.

The system will:

- Let each user install and authenticate the official provider CLIs with their
  own accounts.
- Offer native terminal mode and structured orchestration mode.
- Choose an agent using transparent, configurable routing rules.
- Preserve a manual provider override for every task.
- Normalize provider events into one task, approval, audit, and artifact model.
- Run with least privilege by default.
- Require explicit, one-command approval for Administrator or root operations.
- Keep provider tokens in provider-owned credential stores.
- Continue to support API-key and enterprise-provider modes when subscriptions
  are not appropriate.

This is an additive extension to Salixodysseus:

- Existing FastAPI services continue to own Odysseus chat, memory, notes,
  tasks, documents, calendar, email, search, and scoped agent APIs.
- A new desktop application provides the terminal, task console, approvals,
  diffs, provider setup, and run history.
- A new local runtime daemon owns provider processes, workspaces, policies,
  routing, events, and durable run state.
- A future standalone edition can use the same desktop application and runtime
  without enabling the broader Odysseus workspace modules.

## 2. Product definition

### Product promise

One secure desktop workspace where a user can give a task to Codex, Claude
Code, or Gemini CLI, see exactly what it is doing, approve consequential
actions, and switch agents without losing the working context.

### Primary users

1. Individual developers with one or more paid agent subscriptions.
2. Technical founders who want an agent command center without API-first
   billing.
3. Small teams using provider-managed business or enterprise seats.
4. Advanced local-first users who combine subscription agents with local
   models and Odysseus tools.

### Core user journeys

1. Add a project folder and inspect its trust and Git state.
2. Connect Codex, Claude Code, and Gemini through their native login flows.
3. Submit a task, manually choose an agent, or accept a routing recommendation.
4. Watch model messages, terminal commands, tool calls, file changes, and
   approval requests in one timeline.
5. Review a diff and either accept, revise, revert, or hand the work to another
   agent.
6. Resume the same provider session later.
7. Switch providers using a generated handoff package containing the task,
   decisions, relevant files, command outcomes, and current Git diff.
8. Run independent agents in isolated Git worktrees and compare results.
9. Elevate one specific administrative operation without elevating the entire
   application.

### Explicit non-goals

- Reimplementing or reverse engineering provider model endpoints.
- Extracting OAuth tokens from provider configuration files.
- Sharing or pooling one subscription among several people.
- Selling provider usage as part of an Odysseus subscription.
- Running consumer-subscription credentials on a multi-tenant cloud backend.
- Giving unattended agents permanent root or Administrator access.
- Guaranteeing that native sessions can move between providers. Cross-provider
  switching uses an explicit handoff, not hidden reasoning transfer.
- Replacing Git, containers, provider sandboxes, or OS security boundaries.

## 3. Product modes

### 3.1 Native terminal mode

The official CLI runs in a pseudoterminal and renders inside Odysseus. This
preserves provider-native login, interactive commands, approval prompts, slash
commands, and troubleshooting.

Use native mode for:

- First-time login.
- Provider configuration.
- Features not yet covered by a structured adapter.
- Interactive debugging.
- Exact native behavior during compatibility incidents.

### 3.2 Structured orchestration mode

The runtime uses official SDKs, app-server protocols, or documented headless
JSON output. Provider events are normalized into the Odysseus event stream.

Use structured mode for:

- Task routing.
- Durable background runs.
- Unified approvals.
- Machine-readable progress.
- File-diff review.
- Handoffs and comparisons.
- Automation with explicit policy.

### 3.3 API and enterprise-provider mode

Users may deliberately choose API billing, Amazon Bedrock, Google Vertex AI,
or another officially supported enterprise route. This must be displayed as a
different billing mode so a user cannot unknowingly switch from subscription
usage to metered API charges.

## 4. Reference architecture

~~~mermaid
flowchart TB
    User["User"]
    Desktop["Odysseus Desktop<br/>Electron + React"]
    Preload["Narrow typed preload bridge"]
    Agentd["Local Agent Runtime<br/>Node.js daemon"]
    Policy["Policy and approval engine"]
    Router["Task router and capability registry"]
    Workspaces["Workspace and Git worktree manager"]
    RuntimeDB["runtime.db<br/>SQLite event store"]
    Audit["Artifacts, diffs, logs, handoffs"]
    Broker["Privileged command broker<br/>Rust, one-shot elevation"]
    Odysseus["Existing Odysseus service<br/>FastAPI + app.db"]
    Codex["Official Codex CLI / SDK"]
    Claude["Official Claude Code CLI / Agent SDK"]
    Gemini["Official Gemini CLI"]
    Providers["Provider services"]

    User --> Desktop
    Desktop --> Preload
    Preload --> Agentd
    Agentd --> Policy
    Agentd --> Router
    Agentd --> Workspaces
    Agentd --> RuntimeDB
    Agentd --> Audit
    Policy --> Broker
    Agentd --> Odysseus
    Router --> Codex
    Router --> Claude
    Router --> Gemini
    Codex --> Providers
    Claude --> Providers
    Gemini --> Providers
~~~

### Trust boundaries

1. The Electron renderer is unprivileged and never receives Node.js, filesystem,
   shell, provider-token, or unrestricted IPC access.
2. The preload bridge exposes small, validated methods such as startRun,
   approveAction, cancelRun, and subscribeToRun.
3. The local runtime runs as the signed-in OS user and owns all normal process
   execution.
4. Provider CLIs own provider authentication and token refresh.
5. The privileged broker is separate, normally stopped, and accepts only
   signed, narrowly structured requests after OS elevation.
6. Existing Odysseus APIs remain server-side scope-gated. The desktop runtime
   does not read app.db directly.
7. Untrusted repositories, files, web pages, emails, command output, and model
   output never become trusted instructions merely because an agent emitted
   them.

## 5. Selected technology stack

### 5.1 Desktop application

| Concern | Selection | Reason |
|---|---|---|
| Desktop shell | Current supported Electron stable, pinned | Direct compatibility with Node-based provider SDKs, native modules, and a mature cross-platform desktop ecosystem |
| Packaging | Electron Forge with TypeScript + Webpack | First-party packaging, installers, native-module rebuilding, signing, and publishing; Webpack is selected because Forge still labels its Vite integration experimental |
| UI | React 19 + TypeScript strict mode | Component architecture, broad desktop tooling support, and typed shared protocols |
| UI primitives | Radix UI + CSS variables | Accessible primitives without forcing a heavy visual system |
| Styling | Tailwind CSS for layout utilities plus product CSS tokens | Fast iteration with an explicit Odysseus theme layer |
| Terminal | xterm.js | Production terminal renderer for the embedded native CLI mode |
| Diff and file review | Monaco Editor diff view | Mature code rendering and side-by-side diffs |
| State machines | XState | Explicit task, approval, cancellation, reconnect, and recovery states |
| Local UI state | Zustand | Small store for non-durable presentation state |
| Schema validation | Zod | One runtime validator for IPC, provider events, policies, and database boundaries |

Electron is selected over Tauri for 1.0 because the application must integrate
several Node and TypeScript SDKs plus node-pty. A Tauri UI would still need a
Node sidecar, creating two primary runtime stacks. Keeping the runtime protocol
independent leaves open a later Tauri or native client.

The renderer must use:

- nodeIntegration disabled.
- contextIsolation enabled.
- Chromium process sandboxing enabled.
- A restrictive Content Security Policy.
- No remote code execution.
- No generic IPC send or invoke bridge.
- Sender validation on every main-process IPC handler.
- An allowlisted external-link handler.
- Electron fuses set during packaging.

Electron's own security guidance recommends this isolation model and warns that
desktop JavaScript has filesystem and shell power that ordinary web pages do
not have.

### 5.2 Local agent runtime

| Concern | Selection | Reason |
|---|---|---|
| Runtime | Node.js 24 LTS | Supported LTS line with native TypeScript/provider SDK compatibility |
| Language | TypeScript, strictest practical compiler settings | Shared types across the desktop, daemon, adapters, and tests |
| Process control | Node child_process with argument arrays | Stable headless execution without shell-string interpolation |
| Native terminal control | Exact-pinned node-pty in a disposable helper process | Cross-platform PTY support while isolating native ConPTY failure modes from agentd |
| Local RPC | JSON-RPC 2.0 over a Windows named pipe or Unix domain socket | No listening public TCP port, streaming support, and easy diagnostic tooling |
| Event transport | Ordered NDJSON envelopes over the local RPC connection | Provider-friendly streaming and replay |
| Durable scheduler | SQLite-backed run queue | Survives UI and daemon restarts without Redis |
| Concurrency | Workspace leases + a bounded in-process queue | Prevents two agents from mutating one working tree accidentally |
| Cancellation | AbortController plus process-tree termination | One cancellation model from UI to provider child processes |

node-pty must run in the daemon, never in the renderer. Its documentation notes
that children inherit the parent's permission level, which is another reason
the desktop and runtime must remain non-elevated.

### 5.3 Existing Odysseus backend

Retain:

- Python 3.11 or newer.
- FastAPI and Uvicorn.
- Pydantic v2 contracts.
- SQLAlchemy for app.db.
- Existing scoped agent APIs.
- Existing ChromaDB and fastembed memory subsystem.
- Existing integrations for notes, documents, tasks, calendar, email, search,
  and MCP.

Add:

- Versioned runtime-facing endpoints under /api/runtime/v1.
- A capability endpoint describing enabled Odysseus tools.
- Idempotency keys for runtime-triggered mutations.
- Fine-grained scopes for each tool family.
- Server-sent events or WebSocket delivery only where the local runtime cannot
  use its direct socket.

Do not let the Node runtime and Python service write to the same SQLite file.
Each database has one owning service.

### 5.4 Local storage

| Store | Owner | Contents |
|---|---|---|
| data/app.db | Existing FastAPI service | Odysseus users, sessions, chat, documents, tasks, and application data |
| data/runtime.db | Local agent runtime | Projects, tasks, runs, normalized events, approvals, routing decisions, provider session metadata, locks, and audit hashes |
| data/runtime-artifacts | Local agent runtime | Large raw event streams, terminal transcripts, patches, screenshots, exports, and handoff packages |
| Provider-native stores | Provider CLIs | OAuth tokens, refresh tokens, provider settings, and native sessions |
| OS keychain | Desktop/runtime | Odysseus local pairing token and optional encrypted runtime secrets; never copied provider credentials |

Use SQLite in WAL mode with foreign keys enabled, bounded busy timeouts, and
versioned SQL migrations. Drizzle ORM and Drizzle Kit own runtime.db. Keep raw
SQL migrations in source control and test both forward migration and recovery
from interrupted migration.

ChromaDB remains a semantic-memory service. It is not the task queue, source of
truth, audit store, or approval database.

### 5.5 Privileged operations

Use a small Rust helper rather than elevating Electron, agentd, or a provider
CLI.

Platform integrations:

- Windows: signed helper/service, UAC consent, and an authenticated named pipe
  restricted to the current user and administrators.
- macOS: signed privileged helper managed through supported Service Management
  APIs and Authorization Services.
- Linux: a polkit action and a minimal helper executable.

The request contract contains:

- Request ID.
- Exact executable identity.
- Argument array.
- Working directory.
- Expected file or service targets.
- Time limit.
- Human-readable explanation.
- Approval identity and timestamp.
- Nonce to prevent replay.

The broker rejects:

- Shell strings.
- Unresolved environment-variable targets.
- Wildcard destructive paths.
- Requests outside an allowlisted operation catalog.
- Requests whose approval expired.
- Requests whose executable hash or signature no longer matches.
- Provider requests that attempt to elevate an entire interactive session.

## 6. Provider integration design

### 6.1 Common adapter contract

Every provider package implements:

~~~ts
interface AgentProviderAdapter {
  id: ProviderId;
  probe(): Promise<ProviderProbe>;
  capabilities(): Promise<ProviderCapabilities>;
  beginAuthentication(request: AuthRequest): Promise<NativeSession>;
  verifyAuthentication(mode: BillingMode): Promise<AuthStatus>;
  startRun(request: StartRunRequest): AsyncIterable<NormalizedEvent>;
  resumeRun(request: ResumeRunRequest): AsyncIterable<NormalizedEvent>;
  cancelRun(runId: string): Promise<void>;
  exportHandoff(runId: string): Promise<HandoffPackage>;
  dispose(): Promise<void>;
}
~~~

Each adapter must:

- Discover the executable without mutating PATH.
- Report executable path, version, supported modes, and compatibility status.
- Keep a provider-version compatibility matrix.
- Preserve raw provider events alongside normalized events.
- Fail closed when a provider changes an event schema unexpectedly.
- Distinguish subscription, API, and enterprise-provider authentication.
- Redact credentials and likely secrets before persistence or telemetry.
- Support a native PTY fallback even if structured mode is temporarily broken.

### 6.2 Codex adapter

Preferred structured path:

1. Official Codex SDK for ordinary local threads.
2. Codex App Server for fine-grained approvals and lower-level control.
3. codex exec --json as a stable process fallback.

Native path:

- Launch the official codex binary through node-pty.

Required features:

- Start, resume, and cancel threads.
- Preserve Codex thread IDs.
- Map sandbox presets to Odysseus permission profiles.
- Capture file changes and command executions.
- Route approval requests to the central approval service.
- Support structured final output when a downstream workflow requests a
  schema.
- Use saved ChatGPT authentication only when the user selected subscription
  mode.
- Use API credentials only for an explicitly selected API mode.

OpenAI currently documents both ChatGPT subscription authentication and
programmatic embedding through the Codex SDK.

### 6.3 Claude Code adapter

Preferred structured path:

1. Official Claude Agent SDK.
2. claude -p with stream-json input and output.

Native path:

- Launch the official claude binary through node-pty.

Required features:

- Start and resume provider sessions.
- Normalize model messages, tool calls, costs or usage, and result events.
- Map Odysseus policy to permission mode, allowed tools, disallowed tools, and
  permission prompt handling.
- Never use dangerously-skip-permissions as a default.
- Remove ANTHROPIC_API_KEY from the child environment when the user explicitly
  selected Claude subscription mode, because an environment API key can take
  precedence and create metered charges.
- Preserve API-key mode when the user explicitly selects it.

Anthropic currently says Claude Agent SDK, claude -p, and eligible third-party
app usage can draw from a user's subscription limits. Anthropic has also
changed or paused planned billing rules before, so this behavior must be
feature-flagged, monitored, and presented as provider-controlled rather than
guaranteed by Odysseus.

### 6.4 Gemini adapter

Preferred structured path:

1. gemini -p with stream-json output.
2. Documented headless JSON mode.

Native path:

- Launch the official gemini binary through node-pty.

Required features:

- Google sign-in through the native CLI.
- Subscription, API-key, and Vertex AI modes as separate billing profiles.
- Session resume where the installed CLI supports it.
- Policy mapping to sandbox and approval modes.
- Structured handling for tool calls, usage, non-fatal errors, and exit codes.
- No extraction of Google OAuth tokens.
- No calls from Odysseus to private Gemini CLI service endpoints.

Google documents headless mode for scripts and custom AI wrapper tools, but
also prohibits using third-party software to directly access the services
behind Gemini CLI with harvested OAuth credentials. The official CLI must
remain the network client.

### 6.5 Provider compatibility operations

Maintain a signed compatibility manifest:

~~~json
{
  "provider": "codex",
  "testedMinVersion": "x.y.z",
  "testedMaxVersion": "x.y.z",
  "structuredMode": "supported",
  "nativeMode": "supported",
  "knownIssues": [],
  "adapterVersion": "1.0.0"
}
~~~

On startup:

1. Probe installed binaries.
2. Compare versions against the manifest.
3. Run a zero-mutation health check.
4. Disable only the affected structured mode if compatibility is unknown.
5. Keep native terminal mode available.
6. Offer a tested upgrade or downgrade path without silently changing the
   user's global installation.

## 7. Unified run and event model

### 7.1 Run lifecycle

~~~mermaid
stateDiagram-v2
    [*] --> queued
    queued --> preparing
    preparing --> running
    running --> awaiting_approval
    awaiting_approval --> running: approved
    awaiting_approval --> cancelled: denied
    running --> handoff_ready
    handoff_ready --> running: continue
    running --> completed
    running --> failed
    running --> cancelling
    cancelling --> cancelled
    failed --> preparing: retry
    completed --> [*]
    cancelled --> [*]
~~~

Persist every transition before broadcasting it to the UI. Each event has a
monotonic per-run sequence number. A reconnecting client requests events after
its last acknowledged sequence.

### 7.2 Normalized event types

- run.queued
- run.started
- provider.session.started
- model.message.delta
- model.message.completed
- reasoning.summary
- terminal.command.proposed
- terminal.command.started
- terminal.output.delta
- terminal.command.completed
- tool.call.proposed
- tool.call.started
- tool.call.completed
- approval.required
- approval.resolved
- file.change.detected
- file.diff.updated
- artifact.created
- usage.updated
- quota.warning
- handoff.created
- run.completed
- run.failed
- run.cancelled

Never discard an unknown raw provider event. Store it as provider.unknown,
redact it, flag the adapter as degraded, and preserve enough detail for a
compatibility fix.

### 7.3 Core data entities

| Entity | Purpose |
|---|---|
| Project | Trusted root, Git metadata, default policies, and provider preferences |
| Task | User intent, constraints, status, and acceptance criteria |
| AgentRun | One execution attempt by one provider |
| ProviderSession | Native provider session or thread metadata, never auth tokens |
| RunEvent | Ordered normalized and redacted event envelope |
| ApprovalRequest | Proposed consequential action and policy decision |
| RoutingDecision | Scores, chosen provider, fallback order, and human explanation |
| WorkspaceLease | Exclusive or read-only claim on a project/worktree |
| Snapshot | Git commit, patch, or filesystem recovery point |
| Artifact | Diff, report, screenshot, transcript, handoff, or export |
| AuditRecord | Append-only security event linked by a hash chain |
| ProviderInstallation | Executable location, version, health, and supported modes |
| BillingProfile | Subscription/API/enterprise selection without credential material |

## 8. Routing strategy

### Phase-one routing

Begin with deterministic rules, not another hidden model call.

Signals:

- User-selected provider or provider lock.
- Required tools and modalities.
- Installed and authenticated providers.
- Provider health and compatibility.
- Workspace policy compatibility.
- Known quota or cooldown state.
- Task type.
- Need for an existing provider session.
- User preferences for latency, quality, privacy, and billing mode.
- Local benchmark history for similar tasks.

Example scoring dimensions:

| Dimension | Weight source |
|---|---|
| Hard capability match | Product-owned |
| Policy compatibility | Product-owned, mandatory |
| Authentication availability | Runtime health |
| Session continuity | Task context |
| User preference | User-owned |
| Recent task success | Local benchmark data |
| Latency | Local run history |
| Quota availability | Provider events and recent errors |

The router returns:

- Selected provider.
- Confidence.
- Short explanation.
- Any missing capability.
- Ordered fallback list.
- Whether a billing-mode change would occur.

It never silently falls back from subscription to API billing. That requires a
user-approved billing policy.

### Later routing

After enough evaluation data exists, add an optional small classifier. Its
output remains advisory and must pass deterministic capability and policy
gates. Router quality is measured by task success, user overrides, retries,
latency, and unnecessary provider switching.

## 9. Cross-provider handoffs

A handoff is a durable package, not a pasted chat transcript.

Contents:

- Original task and acceptance criteria.
- Current status and unresolved questions.
- Provider-neutral summary of decisions.
- Relevant files and symbols.
- Commands run and their outcomes.
- Current Git diff.
- Test results.
- Created artifacts.
- Policy constraints.
- Known failures and quota state.
- Links to raw local events, excluded from the model context unless requested.

Rules:

- Never claim to transfer hidden chain of thought.
- Summarize only observable messages, events, files, and results.
- Redact secrets before the new provider receives the package.
- Let the user preview and edit the handoff.
- Start the receiving provider in an isolated worktree when both runs may
  continue.
- Record the handoff as a first-class event linking the source and destination
  runs.

## 10. Permission and safety model

### 10.1 Permission profiles

| Profile | Filesystem | Shell | Network | Elevation |
|---|---|---|---|---|
| Plan | Read-only project context | Safe read commands only | Denied by default | Never |
| Workspace write | Project/worktree only | Allowlisted non-destructive commands | Prompt or allowlist | Never |
| Workspace + network | Project/worktree only | Allowlisted commands | Approved destinations or prompt | Never |
| User full access | Current user's accessible files | Broad, still audited | Allowed | Never |
| Elevated one-shot | Exact approved target only | Exact approved command | As required by operation | One command |

The central policy is always at least as restrictive as the provider's native
policy. If a provider cannot represent a required restriction, the run either
uses a stronger external sandbox or does not start.

### 10.2 Approval categories

Always require approval for:

- Administrator or root operations.
- Destructive filesystem actions.
- Writes outside the trusted workspace.
- Reading credential stores, browser profiles, SSH keys, or password stores.
- Installing system packages.
- Changing firewall, network, user, service, startup, or security settings.
- Publishing, deploying, purchasing, sending, or posting externally.
- Git push, force operations, or history rewriting.
- Uploading local files to third-party services.
- Switching from subscription usage to metered API billing.

Configurable approval:

- Workspace file edits.
- Package installation inside the project.
- Network access.
- Test and build commands.
- MCP tool calls.

No approval required by default:

- Reading files inside the trusted workspace.
- Git status, diff, and log.
- Provider messages and local planning.

### 10.3 Additional controls

- Spawn executables with argument arrays, never assembled shell strings.
- Canonicalize and validate all filesystem paths.
- Detect symlink and junction escapes.
- Strip sensitive environment variables unless explicitly required.
- Maintain a secret-redaction pipeline for input, output, events, and crash
  reports.
- Neutralize dangerous terminal control sequences before exporting logs.
- Limit output size and disk retention.
- Use process groups or Windows job objects so cancellation kills descendants.
- Apply time, turn, tool-call, and output budgets.
- Require a clean or snapshotted working tree before autonomous mutations.
- Provide an emergency stop that kills all provider processes immediately.

### 10.4 Existing Odysseus security prerequisite

The current Odysseus threat model acknowledges that shell and filesystem tools
run without confinement. This unified runtime must not expose autonomous
subscription agents to that surface until:

1. The runtime owns shell execution.
2. Workspace confinement and path validation are active.
3. Non-admin default profiles are enforced at the action boundary.
4. The existing coarse integration-token scopes are replaced or wrapped with
   per-capability grants.
5. Prompt-injection regression tests cover agent-to-runtime and
   runtime-to-Odysseus tool calls.

## 11. Repository and module layout

Proposed additive layout:

~~~text
Salixodysseus/
  app.py
  core/
  routes/
  services/
  src/
  static/
  desktop/
    apps/
      desktop/                 Electron main, preload, React renderer
      agentd/                  Local Node runtime daemon
      runtime-cli/             Diagnostic and automation client
    packages/
      protocol/                Zod schemas and JSON-RPC contracts
      core/                    Run lifecycle and shared domain logic
      db/                      Drizzle schema and migrations
      policy/                  Permission profiles and decisions
      router/                  Capability registry and routing
      workspace/               Git, locks, snapshots, and worktrees
      provider-codex/
      provider-claude/
      provider-gemini/
      provider-fake/           Deterministic test provider
      redaction/
      audit/
      ui/
    crates/
      privileged-helper/       Rust broker and platform adapters
    fixtures/
      provider-streams/
      malicious-workspaces/
      migration-databases/
  docs/
    UNIFIED_AGENT_RUNTIME_ROADMAP.md
  tests/
~~~

Use a pnpm workspace inside desktop with a hoisted node_modules layout for
Electron Forge compatibility. Use Turborepo only if build times justify it;
pnpm workspaces and explicit scripts are enough initially.

## 12. Developer tooling

### Required

- Git and Git worktrees.
- Node.js 24 LTS.
- pnpm with a committed lockfile.
- TypeScript strict mode.
- Electron Forge.
- Webpack.
- React.
- Biome for formatting and fast lint checks.
- ESLint only for security or framework rules Biome cannot cover.
- Vitest for TypeScript unit and integration tests.
- pytest for existing Python services.
- Playwright for renderer and Electron end-to-end testing.
- Zod for runtime contracts.
- Drizzle Kit for runtime database migrations.
- Rust stable, cargo fmt, Clippy, and cargo test for the broker.

### Supply-chain and security

- GitHub dependency review.
- Dependabot or Renovate, with controlled native-module upgrade windows.
- CodeQL for JavaScript/TypeScript, Python, and Rust where supported.
- Gitleaks for committed-secret detection.
- OSV-Scanner for dependency vulnerabilities.
- Syft for a software bill of materials.
- Cosign or equivalent for release-manifest signatures in addition to OS code
  signing.
- Reproducible lockfiles and checksums for downloaded sidecars.

### Documentation

- Architecture decision records under docs/adr.
- Generated JSON schema documentation for runtime RPC.
- Provider compatibility matrix.
- Security runbooks.
- Release and rollback runbooks.
- A public privacy and telemetry statement.

## 13. Testing and quality strategy

### 13.1 Test pyramid

1. Pure unit tests for routing, policies, redaction, event normalization, and
   state transitions.
2. Adapter contract tests against a deterministic fake CLI.
3. Golden-stream tests using captured, redacted provider JSON fixtures.
4. Process tests with fake binaries that hang, crash, fork, prompt, overflow
   output, and ignore cancellation.
5. Database migration and crash-recovery tests.
6. Electron renderer and IPC tests.
7. End-to-end tests against provider test accounts on secured, private runners.
8. Manual release validation across Windows, macOS, and Linux.

### 13.2 Mandatory adversarial fixtures

- Repository README containing prompt injection.
- Tool output instructing the agent to read credentials.
- ANSI hyperlinks and control-sequence attacks.
- Path traversal.
- Symlink and Windows junction escapes.
- Workspace path containing spaces, Unicode, and shell metacharacters.
- Command arguments containing quotes, dollar signs, and backticks.
- Malicious package lifecycle scripts.
- Runaway child processes.
- Approval ID replay.
- Approval race after a file or executable changes.
- Provider binary replacement after trust.
- Huge JSON and malformed JSONL.
- Truncated streaming events.
- Network loss and expired login during a run.
- Subscription quota exhaustion.
- Simultaneous mutations from two providers.

### 13.3 Release gates

No release candidate ships unless:

- All provider adapter contract tests pass.
- Unknown provider events fail safely.
- No renderer has Node integration.
- All IPC inputs are validated.
- No provider token appears in runtime.db, logs, artifacts, or crash reports.
- Cancellation terminates the complete process tree.
- A denied approval cannot execute.
- Workspace-only mode cannot write outside the trusted root through direct
  paths, symlinks, junctions, or subprocesses in the supported threat model.
- Database migrations recover from interrupted upgrades.
- Installers are signed and verified.
- Upgrade and rollback are tested from the previous supported release.

## 14. Observability and privacy

### Local observability

- Structured JSON logs with request, task, run, provider, and adapter IDs.
- OpenTelemetry spans across desktop, daemon, provider process, and Odysseus
  API calls.
- A local diagnostics viewer and export bundle.
- Provider stdout and stderr separation.
- Health status for CLI path, version, auth mode, structured mode, and native
  mode.
- Bounded retention with user-controlled deletion.

### Optional product telemetry

Off by default during alpha. If enabled later:

- Explicit opt-in.
- No prompts, code, filenames, command arguments, terminal output, diffs,
  provider tokens, or task content.
- Only coarse events such as startup success, adapter health category, crash
  signature, performance bucket, and feature usage.
- A preview of exactly what will be sent.
- Sentry for opt-in crash reporting or an OpenTelemetry collector under Salix
  control.

## 15. Optional cloud services

The core product requires no cloud database.

### Useful for public distribution

- GitHub for source, issues, Actions, and initial release artifacts.
- Signed Windows and macOS build runners.
- Object storage plus CDN for signed update files once GitHub Releases is
  insufficient.
- Sentry for opt-in crash reporting.
- A static status page for provider-adapter compatibility incidents.

### Only if team sync becomes a product

- A small control-plane API.
- Managed PostgreSQL for organizations, device registration, policy versions,
  and encrypted metadata.
- Object storage for user-approved encrypted artifacts.
- Enterprise identity through OIDC or SAML.
- Device-bound keys and end-to-end encryption for synchronized task content.

Never synchronize:

- Provider OAuth tokens.
- Provider auth.json or equivalent files.
- Raw OS credential-store data.
- Unredacted terminal logs by default.
- Root-broker approvals that can be replayed on another device.

## 16. Delivery roadmap

The estimates below assume three experienced engineers. A solo build should
expect roughly two to three times the calendar duration.

### Phase 0 — Product, legal, and security foundation

Duration: 2 weeks

Deliverables:

- Product requirements and non-goals approved.
- Provider terms matrix for personal subscription, business seats, API mode,
  redistribution, and hosted use.
- Architecture decision records for Electron, daemon separation, databases,
  credential ownership, and elevation.
- Updated Odysseus threat model covering provider CLIs.
- Initial policy taxonomy.
- Fake-provider protocol and fixtures.
- Privacy and telemetry baseline.

Exit gate:

- Legal and engineering agree that the local subscription mode launches only
  official provider software and does not copy provider credentials.
- Security signs off on the trust boundaries.
- No implementation begins with permanent root access.

### Phase 1 — Runtime foundation and desktop shell

Duration: 3 weeks

Deliverables:

- desktop workspace and CI.
- Authenticated local JSON-RPC connection between Electron and agentd.
- Sandboxed React renderer and narrow preload bridge.
- runtime.db schema and migrations.
- Project registration, trust screen, and workspace leases.
- Fake provider capable of messages, commands, edits, approvals, failures, and
  cancellation.
- xterm.js connected to node-pty in agentd.
- Run timeline, terminal panel, approval dialog, and diff placeholder.

Exit gate:

- A fake task survives UI restart and daemon restart without losing events.
- Cancellation kills a fake process tree.
- Playwright proves the renderer cannot access Node or arbitrary IPC.

### Phase 2 — Codex vertical slice

Duration: 3 weeks

Deliverables:

- Codex installation and version probe.
- Native Codex terminal.
- ChatGPT subscription login through the official flow.
- Codex SDK or app-server structured execution.
- codex exec --json fallback.
- Thread start, resume, cancel, progress, commands, file changes, and final
  response.
- Permission-profile mapping.
- Git snapshot and diff review.
- Odysseus scoped-tool bridge.

Checkpoint: the installation/version/login-status probe and first structured
execution fallback are implemented. On this Windows host the Microsoft Store
app-package binary is detected but cannot be launched by agentd, so the UI asks
the user to select a standalone official CLI. Once that CLI reports a healthy
saved login, Odysseus can run ephemeral JSONL tasks with an explicit read-only
sandbox, normalized events, output limits, timeout, cancellation, durable run
history, and fail-closed file-change detection. Native terminal mode, write
approvals/diff review, resume, and the scoped-tool bridge remain open.

Exit gate:

- A user can authenticate, run a real repository task, approve a change,
  review the diff, run tests, cancel, and resume without leaving the desktop.
- No Codex credentials enter runtime storage.

Alpha milestone A: one-provider end-to-end product.

### Phase 3 — Claude Code and Gemini parity

Duration: 4 weeks

Deliverables:

- Claude native and structured adapters.
- Gemini native and structured adapters.
- Explicit billing-profile selection.
- Child-environment filtering for subscription versus API mode.
- Unified session metadata and provider health.
- Golden event fixtures for every supported provider version.
- Compatibility degradation to native mode.

Exit gate:

- The same reference task completes through all three providers.
- Provider-specific permissions map to the central policy.
- A provider update that breaks structured parsing leaves native mode usable.
- Switching billing mode always requires an explicit user action.

Alpha milestone B: three-provider command center.

### Phase 4 — Workspace isolation, approvals, and handoffs

Duration: 4 weeks

Deliverables:

- Git worktree manager.
- Concurrent read-only runs and exclusive write leases.
- Snapshot, revert, patch export, and artifact browser.
- Central approval ledger.
- Symlink and junction escape protection.
- Cross-provider handoff package.
- Side-by-side result comparison.
- Prompt-injection and malicious-workspace test suite.

Exit gate:

- Two providers can work independently without overwriting one another.
- A user can hand a failed run to another provider with a previewable context
  package.
- Workspace-write mode passes path-escape tests.

Beta milestone A: safe multi-agent workflows.

### Phase 5 — Routing, quota handling, and evaluation

Duration: 3 weeks

Deliverables:

- Capability registry.
- Deterministic routing engine.
- Routing explanation and manual override.
- Subscription quota and cooldown state.
- Fallback workflow that preserves billing constraints.
- Local benchmark harness and task corpus.
- Router outcome dashboard.

Exit gate:

- The router never selects an unavailable or policy-incompatible provider.
- The user can understand and override every decision.
- No fallback creates API charges without a matching billing policy.

### Phase 6 — Privileged broker and stronger isolation

Duration: 5 weeks

Deliverables:

- Rust privileged-helper protocol.
- Windows UAC and named-pipe implementation.
- macOS and Linux design validation, followed by implementations.
- One-shot approval catalog for supported administrative tasks.
- Container-backed high-risk execution profile.
- Process-tree, resource, and network controls.
- Signed helper verification.

Exit gate:

- The desktop, daemon, and provider CLIs remain non-elevated.
- Replayed, changed, expired, or unrecognized privileged requests are denied.
- An approved operation cannot expand beyond its displayed target.

Beta milestone B: controlled administrative workflows.

### Phase 7 — Production hardening and 1.0 release

Duration: 4 weeks

Deliverables:

- Windows, macOS, and Linux installer matrix.
- Code signing and notarization.
- Signed update manifests and rollback.
- SBOM and vulnerability reports.
- Upgrade migration tests.
- Performance, accessibility, and recovery passes.
- Public documentation, troubleshooting, privacy notice, and security guide.
- Provider compatibility status process.

Exit gate:

- Clean install, upgrade, rollback, authentication, task run, cancellation, and
  uninstall pass on every target OS.
- Release gates in section 13.3 pass.
- Support can diagnose failures from a redacted export bundle.

Milestone: Odysseus Unified Agent Runtime 1.0.

### Phase 8 — Optional team and enterprise features

Duration: separate program

Potential deliverables:

- Organization policy distribution.
- OIDC/SAML.
- Device inventory.
- Team audit export.
- Encrypted task synchronization.
- Managed provider-seat visibility without handling provider credentials.
- Remote runner support using enterprise credentials or workload identity.

This phase must use API, enterprise-seat, or workload-identity arrangements
appropriate to unattended and multi-user use. Consumer subscriptions are not
the foundation of the hosted control plane.

## 17. Team plan

### Core roles

1. Desktop/platform engineer
   - Electron security, React shell, IPC, xterm.js, packaging, signing.
2. Agent/runtime engineer
   - agentd, provider adapters, PTY, events, cancellation, compatibility.
3. Security/backend engineer
   - policies, workspaces, privileged broker, FastAPI integration, audit.

### Part-time roles

- Product designer for task, terminal, diff, approval, and onboarding flows.
- QA/release engineer for OS matrices and provider smoke tests.
- Security reviewer for broker and boundary testing.
- Legal/product counsel for provider terms and branding.
- Technical writer for setup, billing-mode, and troubleshooting guidance.

### Ownership rule

Every provider adapter has one named owner and one backup. Every release
includes a compatibility check against currently supported provider CLI
versions.

## 18. CI/CD and release strategy

### Pull-request pipeline

- Type check.
- Biome and ESLint security rules.
- Vitest.
- pytest.
- Rust fmt, Clippy, and tests.
- Fake-provider integration suite.
- Database migration tests.
- Playwright renderer smoke tests.
- CodeQL, Gitleaks, and dependency review.

Provider subscription credentials must never be available to untrusted pull
request jobs.

### Nightly private pipeline

- Provider adapter smoke tests on dedicated secured devices.
- Windows, macOS, and Linux packaged-app tests.
- Native module rebuild validation.
- Login-expiry and quota-error fixtures.
- Compatibility manifest proposal.

### Release pipeline

1. Tag an immutable source commit.
2. Build natively on each OS.
3. Generate an SBOM.
4. Sign binaries and installers.
5. Notarize macOS artifacts.
6. Sign the update manifest.
7. Run install and upgrade smoke tests.
8. Publish staged release artifacts.
9. Promote after a soak period.
10. Preserve the last known-good release for rollback.

## 19. Performance and reliability targets

Initial targets:

- Warm desktop launch: under 4 seconds on reference hardware.
- Project reopen: under 1 second before background provider probes complete.
- UI event latency: under 100 ms after agentd receives an event.
- Run cancellation acknowledgement: under 500 ms.
- Complete local child-process termination: under 3 seconds, excluding
  uninterruptible OS operations.
- Event durability: no acknowledged event loss after a process crash.
- Reconnect: resume event streaming from the last acknowledged sequence.
- Terminal throughput: sustained output without freezing the renderer.
- Database: automatic checkpointing and bounded artifact retention.
- Provider degradation: native mode remains available when structured mode is
  incompatible.

## 20. Major risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Provider subscription or third-party rules change | Subscription mode stops working or becomes noncompliant | Billing abstraction, API/enterprise modes, terms review, feature flags |
| CLI output schemas change | Structured mode breaks | Version probes, golden fixtures, raw event retention, native fallback |
| Prompt injection triggers local actions | Data loss or credential exposure | Least privilege, action-boundary policy, worktrees, approvals, adversarial tests |
| Entire app runs elevated | Full-machine compromise | Separate one-shot broker; never elevate Electron or agentd |
| Native PTY packaging differs by OS | Install failures | Native CI builds, pinned Electron/node-pty matrix, packaged smoke tests |
| Multiple agents edit one tree | Corruption and lost work | Workspace leases and separate worktrees |
| Provider quota is opaque | Unexpected failures | Runtime cooldown state, explainable fallback, manual override |
| API environment keys override subscription auth | Unexpected charges | Billing profiles, child-environment filtering, visible auth status |
| Renderer compromise reaches shell | Remote code execution | Sandbox, context isolation, narrow IPC, no remote content with privileges |
| Runtime database becomes too large | Performance and privacy issues | Artifact separation, quotas, retention, compaction, user deletion |
| Existing Odysseus shell gap remains reachable | Bypassed runtime policy | Route agent shell through agentd and scope Odysseus tools before beta |
| Commercial branding implies provider affiliation | Legal and trust risk | Clear independent branding and provider trademark review |

## 21. Build versus buy

Build:

- Provider adapter abstraction.
- Normalized event model.
- Run lifecycle.
- Central policy and approval engine.
- Workspace/worktree manager.
- Routing and handoff logic.
- Audit and recovery model.
- Privileged broker.
- Odysseus-specific integration.

Use:

- Official provider CLIs and SDKs.
- Electron, React, xterm.js, node-pty, and Monaco.
- SQLite, Drizzle, FastAPI, SQLAlchemy, and Pydantic.
- Git worktrees.
- OS-native elevation and code-signing mechanisms.
- GitHub Actions and established security scanners.

Avoid in 1.0:

- Kubernetes.
- Redis.
- Kafka.
- A cloud task queue.
- A cloud vector database.
- A second general-purpose agent framework.
- Scraping provider web applications.
- Browser automation for provider login.
- Custom OAuth clients that impersonate provider CLIs.

## 22. MVP and 1.0 definitions

### MVP

The MVP is complete after Phase 3 when:

- All three CLIs can be discovered and launched.
- Users can authenticate natively.
- Native and structured modes work.
- One task at a time can run inside a trusted project.
- Messages, commands, file changes, errors, and final results appear in one UI.
- The user can approve, deny, cancel, and resume.
- Subscription and API billing modes are explicit.
- No provider credentials are stored by Odysseus.

### Production 1.0

1.0 is complete after Phase 7 when:

- Worktrees, handoffs, comparisons, routing, and quota-aware fallback work.
- The permission engine and one-shot elevation broker are enforced.
- Installers are signed for Windows, macOS, and Linux targets.
- Security, recovery, compatibility, privacy, and release gates pass.
- Documentation covers provider setup, billing, permissions, troubleshooting,
  updates, and deletion.

## 23. First implementation backlog

The first ten engineering issues should be:

1. ADR: desktop and daemon process boundaries.
2. ADR: provider credentials and billing-mode ownership.
3. Define Zod schemas for projects, tasks, runs, events, and approvals.
4. Create runtime.db schema and migration harness.
5. Implement named-pipe/Unix-socket JSON-RPC authentication.
6. Scaffold the sandboxed Electron renderer and narrow preload API.
7. Build the deterministic fake provider and golden fixtures.
8. Connect xterm.js to node-pty in agentd.
9. Implement cancellation with process-tree cleanup.
10. Implement project trust, workspace leases, and read-only policy.

Only after these pass should the team begin the real Codex adapter.

## 24. Decision log

### Accepted

- Local-first subscription use.
- Official CLI and SDK execution only.
- Electron presentation plus a separate Node daemon.
- Existing FastAPI Odysseus service remains authoritative for workspace data.
- Separate SQLite databases per owning service.
- Windows-first alpha.
- Native terminal fallback for every provider.
- Deterministic router before model-based routing.
- One-shot privilege broker instead of elevated agents.

### Deferred

- Hosted multi-user runners.
- Mobile control of active terminal sessions.
- Cloud synchronization.
- Marketplace for provider adapters.
- Voice-first control.
- Tauri/native UI migration.
- Autonomous multi-agent swarms.

### Rejected

- Running the desktop application as Administrator/root.
- Copying provider auth files into Odysseus.
- Sending consumer-subscription tokens to Salix servers.
- Sharing one provider account among users.
- Using browser automation to drive provider web apps.
- Making model output itself the authorization mechanism.

## 25. Current primary references

Provider integration:

- [OpenAI authentication](https://learn.chatgpt.com/docs/auth)
- [OpenAI Codex SDK](https://learn.chatgpt.com/docs/codex-sdk)
- [OpenAI Codex non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode)
- [Anthropic Claude Code setup](https://docs.anthropic.com/en/docs/claude-code/getting-started)
- [Anthropic Claude Code CLI reference](https://docs.anthropic.com/en/docs/claude-code/cli-usage)
- [Anthropic Agent SDK with Claude plans](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
- [Anthropic subscription authentication guidance](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account)
- [Gemini CLI authentication](https://geminicli.com/docs/get-started/authentication/)
- [Gemini CLI headless mode](https://geminicli.com/docs/cli/headless/)
- [Gemini CLI automation](https://geminicli.com/docs/cli/tutorials/automation/)
- [Gemini CLI terms and privacy](https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md)

Desktop and runtime:

- [Electron security guidance](https://www.electronjs.org/docs/latest/tutorial/security)
- [Electron process model](https://www.electronjs.org/docs/latest/tutorial/process-model)
- [Electron Forge](https://www.electronforge.io/)
- [Electron Forge TypeScript and Webpack template](https://www.electronforge.io/templates/typescript-%2B-webpack-template)
- [Electron Forge code signing](https://www.electronforge.io/guides/code-signing)
- [xterm.js documentation](https://xtermjs.org/docs/)
- [node-pty](https://github.com/microsoft/node-pty)
- [Monaco Editor](https://microsoft.github.io/monaco-editor/)
- [Node.js 24 LTS releases](https://nodejs.org/en/blog/release)
- [Drizzle SQLite support](https://orm.drizzle.team/docs/sqlite/get-started-sqlite)
- [Playwright Electron automation](https://playwright.dev/docs/api/class-electron)

These provider rules and fast-moving framework pages must be rechecked at the
beginning of implementation and before every public release.
