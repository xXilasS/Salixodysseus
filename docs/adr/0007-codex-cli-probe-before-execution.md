# ADR 0007: Probe the official Codex CLI before enabling execution

Status: accepted

## Context

Odysseus must use the user's official Codex installation and saved provider
authentication without extracting credentials or imitating private APIs. The
Windows Store desktop package can expose a discoverable `codex.exe` whose app
package permissions prevent agentd from launching it.

## Decision

The first Codex adapter slice is read-only inventory. Agentd searches its
credential-stripped PATH, invokes an executable directly with `shell: false`,
and runs only `--version` and `login status` under short time and output limits.
It never reads auth files, starts login UI, or begins a model task. `.cmd` and
`.bat` shims are reported as degraded rather than passed through a shell.

An access-denied Store binary is represented as installed but unhealthy, with
guidance to install or explicitly configure an official CLI executable. This
distinguishes discovery from usability and avoids silently falling back to an
unsafe launch mechanism.

## Consequences

- Provider inventory is honest on packaged Windows installations.
- Subscription authentication remains owned by the official CLI.
- The probe remains the execution gate. ADR 0008 enables only the narrower
  structured, ephemeral, read-only fallback after normalization, cancellation,
  persistence, and fail-closed boundaries were implemented.
