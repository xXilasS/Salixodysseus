import { z } from "zod";

export const providerIdSchema = z.enum(["codex", "claude", "gemini", "fake"]);
export type ProviderId = z.infer<typeof providerIdSchema>;

export const billingModeSchema = z.enum([
  "subscription",
  "api",
  "enterprise",
  "mock",
]);
export type BillingMode = z.infer<typeof billingModeSchema>;

export const permissionProfileSchema = z.enum([
  "plan",
  "workspace_write",
  "workspace_network",
  "user_full_access",
  "elevated_one_shot",
]);
export type PermissionProfile = z.infer<typeof permissionProfileSchema>;

export const workspaceTrustStateSchema = z.enum([
  "untrusted",
  "trusted_read",
  "trusted_write",
]);
export type WorkspaceTrustState = z.infer<typeof workspaceTrustStateSchema>;

export const workspaceLeaseModeSchema = z.enum(["shared_read", "exclusive"]);
export type WorkspaceLeaseMode = z.infer<typeof workspaceLeaseModeSchema>;

export const workspaceDescriptorSchema = z.object({
  projectId: z.uuid().nullable(),
  name: z.string().trim().min(1).max(200),
  canonicalPath: z.string().trim().min(1).max(4_096),
  trustState: workspaceTrustStateSchema,
  trustedAt: z.iso.datetime().nullable(),
});
export type WorkspaceDescriptor = z.infer<typeof workspaceDescriptorSchema>;

export const taskSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(100_000),
  acceptanceCriteria: z.array(z.string().trim().min(1).max(1_000)).max(100),
  createdAt: z.iso.datetime(),
});
export type Task = z.infer<typeof taskSchema>;

const proposalMetadataSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  runId: z.uuid(),
  providerId: providerIdSchema,
  source: z.enum(["ai", "mock"]),
  summary: z.string().trim().min(1).max(500),
  confidence: z.number().min(0).max(1),
  createdAt: z.iso.datetime(),
});

const clarifyActionSchema = z.object({
  action: z.literal("clarify"),
  params: z.object({
    question: z.string().trim().min(1).max(1_000),
  }),
});

const runCommandActionSchema = z.object({
  action: z.literal("run_command"),
  params: z.object({
    executable: z.string().trim().min(1).max(1_024),
    args: z.array(z.string().max(4_096)).max(128),
    cwd: z.string().trim().min(1).max(4_096),
    rationale: z.string().trim().min(1).max(1_000),
  }),
});

const writeFileActionSchema = z.object({
  action: z.literal("write_file"),
  params: z.object({
    targetPath: z.string().trim().min(1).max(4_096),
    content: z.string().max(1_000_000),
    overwrite: z.boolean(),
  }),
});

const applyPatchActionSchema = z.object({
  action: z.literal("apply_patch"),
  params: z.object({
    patch: z.string().min(1).max(1_000_000),
    paths: z.array(z.string().trim().min(1).max(4_096)).min(1).max(256),
  }),
});

const requestNetworkActionSchema = z.object({
  action: z.literal("request_network"),
  params: z.object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
    url: z.url(),
    rationale: z.string().trim().min(1).max(1_000),
  }),
});

const requestElevationActionSchema = z.object({
  action: z.literal("request_elevation"),
  params: z.object({
    operationCatalogId: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[a-z0-9][a-z0-9._-]*$/),
    arguments: z.record(z.string(), z.string().max(4_096)),
    rationale: z.string().trim().min(1).max(1_000),
  }),
});

export const proposedActionPayloadSchema = z.discriminatedUnion("action", [
  clarifyActionSchema,
  runCommandActionSchema,
  writeFileActionSchema,
  applyPatchActionSchema,
  requestNetworkActionSchema,
  requestElevationActionSchema,
]);

export const proposedActionSchema = z.intersection(
  proposalMetadataSchema,
  proposedActionPayloadSchema,
);
export type ProposedAction = z.infer<typeof proposedActionSchema>;

export const approvalDecisionSchema = z.enum(["approved", "denied"]);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

export const approvalReviewSchema = z.object({
  id: z.uuid(),
  proposalId: z.uuid(),
  decision: approvalDecisionSchema,
  reviewerId: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(1_000),
  reviewedAt: z.iso.datetime(),
});
export type ApprovalReview = z.infer<typeof approvalReviewSchema>;

export const executionResultSchema = z.object({
  ok: z.boolean(),
  message: z.string().trim().min(1).max(2_000),
  artifactIds: z.array(z.uuid()).max(1_000).default([]),
});
export type ExecutionResult = z.infer<typeof executionResultSchema>;

export const runEventTypeSchema = z.enum([
  "run.queued",
  "run.started",
  "run.awaiting_approval",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "provider.session.started",
  "model.message.delta",
  "model.message.completed",
  "terminal.command.proposed",
  "terminal.command.started",
  "terminal.output.delta",
  "terminal.command.completed",
  "approval.required",
  "approval.resolved",
  "file.change.detected",
  "file.diff.updated",
  "artifact.created",
  "usage.updated",
  "quota.warning",
  "handoff.created",
  "provider.diagnostic",
  "provider.unknown",
]);
export type RunEventType = z.infer<typeof runEventTypeSchema>;

export const normalizedRunEventSchema = z.object({
  id: z.uuid(),
  runId: z.uuid(),
  taskId: z.uuid(),
  providerId: providerIdSchema,
  sequence: z.number().int().positive(),
  type: runEventTypeSchema,
  timestamp: z.iso.datetime(),
  payload: z.record(z.string(), z.unknown()),
});
export type NormalizedRunEvent = z.infer<typeof normalizedRunEventSchema>;

export const persistedRunStatusSchema = z.enum([
  "running",
  "awaiting_approval",
  "completed",
  "failed",
  "cancelled",
]);
export type PersistedRunStatus = z.infer<typeof persistedRunStatusSchema>;

export const persistedApprovalSchema = z.object({
  proposal: proposedActionSchema,
  status: z.enum(["pending", "approved", "denied"]),
  reviewerId: z.string().trim().min(1).max(200).nullable(),
  reviewReason: z.string().trim().min(1).max(1_000).nullable(),
  requestedAt: z.iso.datetime(),
  reviewedAt: z.iso.datetime().nullable(),
});
export type PersistedApproval = z.infer<typeof persistedApprovalSchema>;

export const persistedRunSnapshotSchema = z.object({
  runId: z.uuid(),
  taskId: z.uuid(),
  projectId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  prompt: z.string().trim().min(1).max(100_000),
  providerId: providerIdSchema,
  billingMode: billingModeSchema,
  permissionProfile: permissionProfileSchema,
  status: persistedRunStatusSchema,
  startedAt: z.iso.datetime().nullable(),
  completedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
  events: z.array(normalizedRunEventSchema).max(100_000),
  approval: persistedApprovalSchema.nullable(),
});
export type PersistedRunSnapshot = z.infer<typeof persistedRunSnapshotSchema>;

export const providerProbeSchema = z.object({
  providerId: providerIdSchema,
  installed: z.boolean(),
  healthy: z.boolean(),
  executablePath: z.string().max(4_096).nullable(),
  version: z.string().max(200).nullable(),
  billingModes: z.array(billingModeSchema),
  structuredMode: z.enum(["supported", "degraded", "unsupported"]),
  nativeMode: z.enum(["supported", "degraded", "unsupported"]),
  detail: z.string().max(2_000),
});
export type ProviderProbe = z.infer<typeof providerProbeSchema>;

export const providerCapabilitiesSchema = z.object({
  providerId: providerIdSchema,
  supportsResume: z.boolean(),
  supportsNativeMode: z.boolean(),
  supportsStructuredMode: z.boolean(),
  supportsApprovals: z.boolean(),
  permissionProfiles: z.array(permissionProfileSchema),
});
export type ProviderCapabilities = z.infer<
  typeof providerCapabilitiesSchema
>;

export const startRunRequestSchema = z.object({
  task: taskSchema,
  runId: z.uuid(),
  providerId: providerIdSchema,
  cwd: z.string().trim().min(1).max(4_096),
  billingMode: billingModeSchema,
  permissionProfile: permissionProfileSchema,
});
export type StartRunRequest = z.infer<typeof startRunRequestSchema>;

export const auditEventTypeSchema = z.enum([
  "action.invalid",
  "action.proposed",
  "action.approved",
  "action.denied",
  "action.executed",
  "action.failed",
  "workspace.trusted",
  "workspace.trust_revoked",
  "workspace.lease_acquired",
  "workspace.lease_released",
]);
export type AuditEventType = z.infer<typeof auditEventTypeSchema>;

export const auditRecordSchema = z.object({
  id: z.uuid(),
  type: auditEventTypeSchema,
  proposalId: z.uuid().nullable(),
  actorId: z.string().trim().min(1).max(200),
  timestamp: z.iso.datetime(),
  metadata: z.record(z.string(), z.unknown()),
});
export type AuditRecord = z.infer<typeof auditRecordSchema>;

export const RPC_PROTOCOL_VERSION = 1 as const;

export const rpcIdSchema = z.union([
  z.string().min(1).max(128),
  z.number().int().safe(),
]);
export type RpcId = z.infer<typeof rpcIdSchema>;

export const rpcRequestSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: rpcIdSchema,
    method: z.string().trim().min(1).max(128),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();
export type RpcRequest = z.infer<typeof rpcRequestSchema>;

export const rpcNotificationSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    method: z.string().trim().min(1).max(128),
    params: z.record(z.string(), z.unknown()),
  })
  .strict();
export type RpcNotification = z.infer<typeof rpcNotificationSchema>;

export const rpcErrorObjectSchema = z.object({
  code: z.number().int(),
  message: z.string().trim().min(1).max(1_000),
  data: z.unknown().optional(),
});
export type RpcErrorObject = z.infer<typeof rpcErrorObjectSchema>;

export const rpcSuccessResponseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: rpcIdSchema,
    result: z.unknown(),
  })
  .strict();

export const rpcErrorResponseSchema = z
  .object({
    jsonrpc: z.literal("2.0"),
    id: rpcIdSchema.nullable(),
    error: rpcErrorObjectSchema,
  })
  .strict();

export const rpcResponseSchema = z.union([
  rpcSuccessResponseSchema,
  rpcErrorResponseSchema,
]);
export type RpcResponse = z.infer<typeof rpcResponseSchema>;

export const rpcAuthenticationParamsSchema = z.object({
  token: z
    .string()
    .length(43)
    .regex(/^[A-Za-z0-9_-]+$/),
});

export const rpcAuthenticationResultSchema = z.object({
  authenticated: z.literal(true),
  protocolVersion: z.literal(RPC_PROTOCOL_VERSION),
});

export const rpcHealthResultSchema = z.object({
  service: z.literal("odysseus-agentd"),
  protocolVersion: z.literal(RPC_PROTOCOL_VERSION),
  pid: z.number().int().positive(),
  startedAt: z.iso.datetime(),
});
export type RpcHealthResult = z.infer<typeof rpcHealthResultSchema>;

export const rpcProviderListResultSchema = z.object({
  providers: z.array(providerProbeSchema),
});
export type RpcProviderListResult = z.infer<
  typeof rpcProviderListResultSchema
>;

export const rpcStartMockRunParamsSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  projectId: z.uuid(),
});
export type RpcStartMockRunParams = z.infer<
  typeof rpcStartMockRunParamsSchema
>;

export const rpcStartRunParamsSchema = z.object({
  prompt: z.string().trim().min(1).max(100_000),
  projectId: z.uuid(),
  providerId: z.enum(["fake", "codex"]).default("fake"),
});
export type RpcStartRunParams = z.infer<typeof rpcStartRunParamsSchema>;

export const rpcStartRunResultSchema = z.object({
  runId: z.uuid(),
  taskId: z.uuid(),
});
export type RpcStartRunResult = z.infer<typeof rpcStartRunResultSchema>;

export const rpcConfigureCodexParamsSchema = z.object({
  executablePath: z.string().trim().min(1).max(4_096),
});

export const rpcConfigureCodexResultSchema = z.object({
  provider: providerProbeSchema,
});
export type RpcConfigureCodexResult = z.infer<
  typeof rpcConfigureCodexResultSchema
>;

export const rpcClearCodexResultSchema = z.object({
  cleared: z.literal(true),
});

export const rpcListRecentRunsParamsSchema = z.object({
  projectId: z.uuid().optional(),
  limit: z.number().int().min(1).max(100).default(20),
});
export type RpcListRecentRunsParams = z.infer<
  typeof rpcListRecentRunsParamsSchema
>;

export const rpcListRecentRunsResultSchema = z.object({
  runs: z.array(persistedRunSnapshotSchema).max(100),
});
export type RpcListRecentRunsResult = z.infer<
  typeof rpcListRecentRunsResultSchema
>;

export const rpcCancelRunParamsSchema = z.object({
  runId: z.uuid(),
});

export const rpcCancelRunResultSchema = z.object({
  runId: z.uuid(),
  cancelled: z.boolean(),
  status: z.enum(["cancelled", "already_terminal", "not_found"]),
});
export type RpcCancelRunResult = z.infer<typeof rpcCancelRunResultSchema>;

export const rpcInspectWorkspaceParamsSchema = z.object({
  path: z.string().trim().min(1).max(4_096),
});

export const rpcTrustWorkspaceParamsSchema = z.object({
  path: z.string().trim().min(1).max(4_096),
  name: z.string().trim().min(1).max(200),
  trustState: z.enum(["trusted_read", "trusted_write"]),
});

export const rpcRevokeWorkspaceTrustParamsSchema = z.object({
  projectId: z.uuid(),
});

export const rpcWorkspaceResultSchema = z.object({
  workspace: workspaceDescriptorSchema,
});
export type RpcWorkspaceResult = z.infer<typeof rpcWorkspaceResultSchema>;

export const rpcWorkspaceListResultSchema = z.object({
  workspaces: z.array(workspaceDescriptorSchema).max(10_000),
});
export type RpcWorkspaceListResult = z.infer<
  typeof rpcWorkspaceListResultSchema
>;

export const rpcResolveApprovalParamsSchema = z.object({
  runId: z.uuid(),
  proposal: proposedActionSchema,
  decision: approvalDecisionSchema,
  reason: z.string().trim().min(1).max(1_000),
});

export const rpcResolveApprovalResultSchema = z.object({
  runId: z.uuid(),
  status: z.enum(["completed", "failed", "denied"]),
  execution: executionResultSchema.nullable(),
});
export type RpcResolveApprovalResult = z.infer<
  typeof rpcResolveApprovalResultSchema
>;

export const rpcRunEventNotificationSchema = z.object({
  jsonrpc: z.literal("2.0"),
  method: z.literal("run.event"),
  params: z.object({
    event: normalizedRunEventSchema,
  }),
});
export type RpcRunEventNotification = z.infer<
  typeof rpcRunEventNotificationSchema
>;
