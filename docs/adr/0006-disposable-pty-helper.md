# ADR 0006: Isolate native PTYs in disposable helper processes

Status: accepted  
Date: 2026-08-23

## Context

Odysseus needs a real terminal abstraction for official agent CLIs. On Windows,
node-pty provides ConPTY support, but current native failure modes include a
worker that can keep Node alive after a terminal exits and unsafe behavior
around writes racing with termination. A native fault must not pin or crash the
authenticated orchestration daemon.

## Decision

- Pin `node-pty` to `1.2.0-beta.15`; upgrades require a packaged Windows smoke
  test and process-tree cancellation test.
- Load node-pty only inside one disposable helper process per terminal command.
- Send the validated executable, argument vector, canonical working directory,
  and stripped environment to the helper over stdin. Never construct a shell
  command string.
- Stream framed PTY data back to agentd, remove terminal control sequences, and
  cap retained output at 1 MiB.
- Enforce a 30-second default command budget for the initial vertical slice.
- On completion, cancellation, timeout, malformed framing, or native failure,
  terminate the helper and its descendant process tree. The long-lived daemon
  remains available.
- Initially allow only native `.exe`/`.com` resolution on Windows. Provider
  wrapper scripts require a later, separately reviewed launcher design.

## Consequences

The packaged application carries the pinned native module beside the daemon
instead of inside the renderer or asar. Each command pays a small process-start
cost, but native PTY lifecycle defects are contained, cancellation is testable,
and the desktop security boundary remains narrow.
