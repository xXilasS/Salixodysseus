# ADR 0001: Desktop and runtime process boundaries

Status: accepted  
Date: 2026-08-23

## Context

The unified agent product needs a desktop interface, native terminals, local
filesystem access, durable background runs, and three provider integrations.
Rendering untrusted repository or model content in the same process that owns
shell access would make a renderer compromise a host compromise.

## Decision

Use four explicit boundaries:

1. A sandboxed Electron renderer owns presentation only.
2. A narrow preload bridge exposes versioned, validated application methods.
3. A separate Node.js daemon owns provider processes, runtime state, policies,
   workspaces, and normal user-level execution.
4. A future privileged helper performs only one approved administrative
   operation at a time.

The existing FastAPI service remains authoritative for Odysseus workspace data.
The daemon communicates with it through scoped APIs and never reads app.db
directly.

The renderer has Node integration disabled, context isolation enabled, process
sandboxing enabled, and no generic IPC primitive.

## Consequences

- The desktop can be replaced without replacing the runtime.
- A daemon crash does not grant the renderer shell access.
- Native PTY and provider SDK code stays outside Chromium renderers.
- More protocol and recovery work is required than in a single-process app.
- The local RPC protocol must be authenticated and versioned.

## Rejected alternatives

- Running provider processes directly from the renderer.
- Giving the renderer a generic shell or filesystem bridge.
- Running the complete application as Administrator or root.
- Replacing the existing Odysseus backend during the first product release.
