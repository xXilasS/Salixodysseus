# ADR 0008: Enable a read-only Codex JSONL execution slice

Status: accepted

## Context

Odysseus needs a real-provider vertical slice without taking ownership of
provider authentication or granting a new mutation path. The official Codex
CLI exposes a non-interactive JSONL mode suitable for a separately supervised
local process, while the existing approval pipeline is not yet capable of
reviewing Codex-generated writes and diffs.

## Decision

Agentd may start a configured, healthy official Codex executable directly with
`shell: false` and these fixed controls:

```text
codex exec --json --ephemeral --sandbox read-only -- <task prompt>
```

The option terminator prevents a prompt beginning with `--` from being parsed
as a CLI flag. Only the task prompt and trusted canonical repository root are variable. The
adapter reuses provider-owned saved CLI authentication; it neither reads auth
files nor forwards API-key environment variables. The renderer can select an
executable but cannot provide arbitrary arguments or invoke a shell.

The adapter parses one bounded JSON object per line into the canonical event
model. It caps total stdout, line size, stderr, event count, normalized text,
and wall-clock time. Malformed envelopes, excess output, unexpected file-change
items, failed turns, missing completion, or nonzero process exit all terminate
as `run.failed`. Cancellation and daemon disposal terminate the provider
process tree. Runs and normalized events use the existing durable SQLite and
exclusive-workspace-lease path.

## Consequences

- Users can perform real Codex repository inspection from the desktop once a
  standalone official CLI confirms saved authentication.
- This slice cannot write, approve changes, resume sessions, expose a native
  Codex terminal, or bridge Odysseus tools.
- A Microsoft Store app-package executable that agentd cannot launch remains
  visible as degraded; Odysseus does not bypass package permissions.
- New Codex JSONL event types are preserved as bounded `provider.unknown`
  events. Security-relevant schema drift fails closed where required.
- Provider compatibility and a real-account smoke test remain release gates on
  secured private runners; local automated tests use deterministic fixtures.
