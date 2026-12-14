# ADR 0005: Authenticated local runtime RPC

Status: accepted  
Date: 2026-08-23

## Context

The sandboxed Electron renderer must not spawn provider processes, receive
provider credentials, or gain arbitrary Node access. The separate Node daemon
still needs a local command and event channel that works on Windows first and
can move to macOS and Linux without changing the domain protocol.

## Decision

- Use newline-delimited JSON-RPC 2.0 over a unique per-launch Windows named
  pipe or Unix-domain socket.
- The Electron main process generates a 256-bit token. It is passed to the
  daemon through its restricted child environment, removed by the daemon
  immediately after reading, and never placed in argv, storage, logs, or the
  renderer.
- The first message must be `rpc.authenticate`. Token comparison is
  constant-time, a failed token closes the connection, and ordinary RPC
  request envelopes cannot contain credential fields.
- Requests, responses, method parameters, provider results, and streamed run
  events are Zod-validated. Unknown methods fail closed.
- Frames are capped at one MiB. Fragmented frames are reassembled, malformed
  JSON is rejected, and transport failures do not crash the daemon.
- The preload exposes only snapshot, mock-run start, cancellation, status, and
  event functions. Raw IPC, pipe names, tokens, and process APIs remain hidden.
- RPC authentication proves that the desktop launched the daemon. It is not
  human approval and never authorizes a proposed action to execute.

## Consequences

- The desktop and daemon can evolve independently behind a versioned protocol.
- Provider keys already present in the desktop environment are not inherited
  by the mock daemon.
- The current token bootstrap assumes the local user account and host are not
  already compromised. OS-specific pipe ACLs and inherited secret handles are
  later hardening work.
- Native terminal streaming will require a bounded binary or chunked event
  strategy rather than increasing the JSON frame limit without review.

## Rejected alternatives

- Enabling Node integration in the renderer.
- Passing the token on the command line.
- Persisting a reusable daemon secret.
- Treating a successful RPC handshake as permission to execute a model action.
- Opening a fixed unauthenticated localhost TCP port.
