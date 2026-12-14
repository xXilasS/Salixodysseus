# ADR 0004: Runtime storage ownership

Status: accepted  
Date: 2026-08-23

## Context

The existing FastAPI application owns app.db. The new Node runtime needs a
durable queue, ordered run events, approvals, provider session metadata,
workspace leases, and an audit chain. Sharing one SQLite file across two ORMs
would create migration and ownership ambiguity.

## Decision

- FastAPI and SQLAlchemy continue to own data/app.db.
- The Node daemon and Drizzle own data/runtime.db.
- Large terminal streams, patches, screenshots, exports, and handoffs live in
  data/runtime-artifacts.
- ChromaDB remains semantic memory and is not a task queue or audit store.
- Services communicate through APIs or the local runtime protocol rather than
  cross-writing databases.
- runtime.db uses foreign keys, WAL mode for file databases, a busy timeout,
  and versioned SQL migrations.
- The database package pins Drizzle 1.0.0-rc.4 exactly because the
  `node:sqlite` driver is not present in the stable 0.x line. Revisit this pin
  when Drizzle 1.0 becomes stable.
- Provider secrets are prohibited from every runtime table.

## Consequences

- Each database has one migration owner.
- Runtime state can be backed up or deleted independently from user workspace
  content.
- Cross-service operations require idempotency and reconciliation rather than
  shared transactions.

## Rejected alternatives

- Adding runtime tables to app.db from Node.
- Using ChromaDB as durable workflow state.
- Introducing Redis or a cloud queue for the local-first release.
