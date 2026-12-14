# ADR 0003: Propose, approve, execute, and audit

Status: accepted  
Date: 2026-08-23

## Context

Provider output is non-deterministic and may be influenced by malicious
repository content, tool output, or prompt injection. Treating a model response
as authorization would allow fuzzy text to mutate files or execute commands.

## Decision

Every consequential action follows one deterministic lifecycle:

1. Propose: a provider emits a structured proposal.
2. Validate: the proposal passes the shared Zod grammar.
3. Review: the user sees the exact operation, targets, and rationale.
4. Approve or deny: the reviewed payload is validated again.
5. Execute: a deterministic handler performs only the approved action.
6. Audit: success, failure, denial, and invalid execution attempts are
   appended to the audit sink.

Clarification proposals are never executable. A missing real provider uses a
clearly labeled deterministic fake provider for tests and development; it never
pretends to be AI.

The action executor is the only mutation boundary. Provider adapters cannot
write directly through the proposal pipeline.

## Consequences

- The same approval contract applies to all providers.
- A user-edited or tampered approval payload cannot bypass validation.
- Tests can prove that no mutation occurs before approval.
- Read-only model output and provider events do not require approval.
- Native provider modes still require an external policy mapping before they
  may run autonomously.

## Rejected alternatives

- Executing commands parsed from free-form model text.
- Treating provider confidence as authorization.
- Silent fake AI output when a provider is unavailable.
- Auditing only successful operations.
