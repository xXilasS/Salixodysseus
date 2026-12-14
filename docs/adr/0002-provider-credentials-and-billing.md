# ADR 0002: Provider credentials and billing ownership

Status: accepted  
Date: 2026-08-23

## Context

Codex, Claude Code, and Gemini CLI can operate under several authentication and
billing modes. An application that copies subscription tokens, lets API keys
silently override subscriptions, or pools accounts would create security,
billing, and provider-terms risks.

## Decision

- The official provider CLI owns login, token refresh, and credential storage.
- Odysseus stores provider executable metadata, native session identifiers,
  health, and the user's chosen billing mode only.
- Provider OAuth files and tokens are never copied into runtime.db, app.db,
  artifacts, logs, telemetry, or Salix services.
- Subscription, API, and enterprise-provider modes are separate billing
  profiles.
- A child process receives only the environment required for its selected
  billing profile.
- A fallback may not change billing mode without an explicit user policy or
  approval.
- Native terminal mode remains available for login and compatibility recovery.
- Hosted multi-user runners use appropriate API, enterprise-seat, or workload
  identity arrangements instead of consumer-subscription credentials.

## Consequences

- Users keep provider-native account control.
- Odysseus cannot promise that provider subscription rules or limits will
  remain unchanged.
- Provider health checks must detect likely auth and billing conflicts without
  reading secret files.
- Real-provider tests require secured, private runners and must never run with
  credentials in untrusted pull requests.

## Rejected alternatives

- Reading or exporting provider token files.
- Browser automation against provider web applications.
- Sending consumer subscription tokens to a Salix backend.
- Automatically falling back from a subscription to metered API billing.
