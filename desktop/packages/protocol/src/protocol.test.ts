import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  normalizedRunEventSchema,
  proposedActionSchema,
  RPC_PROTOCOL_VERSION,
  rpcAuthenticationParamsSchema,
  rpcConfigureCodexParamsSchema,
  rpcRequestSchema,
  rpcRunEventNotificationSchema,
  rpcStartRunParamsSchema,
  type ProposedAction,
} from "./index.js";

describe("runtime protocol", () => {
  it("accepts a bounded command proposal", () => {
    const proposal: ProposedAction = {
      id: randomUUID(),
      taskId: randomUUID(),
      runId: randomUUID(),
      providerId: "fake",
      source: "mock",
      summary: "[MOCK] Check the installed Node version.",
      confidence: 1,
      createdAt: new Date().toISOString(),
      action: "run_command",
      params: {
        executable: "node",
        args: ["--version"],
        cwd: "C:\\workspace",
        rationale: "Verify the development runtime.",
      },
    };

    expect(proposedActionSchema.safeParse(proposal).success).toBe(true);
  });

  it("rejects an unknown executable action", () => {
    const invalid = {
      id: randomUUID(),
      taskId: randomUUID(),
      runId: randomUUID(),
      providerId: "fake",
      source: "mock",
      summary: "[MOCK] Unsupported action.",
      confidence: 1,
      createdAt: new Date().toISOString(),
      action: "drop_database",
      params: {},
    };

    expect(proposedActionSchema.safeParse(invalid).success).toBe(false);
  });

  it("requires positive ordered event sequences", () => {
    const event = {
      id: randomUUID(),
      runId: randomUUID(),
      taskId: randomUUID(),
      providerId: "fake",
      sequence: 0,
      type: "run.started",
      timestamp: new Date().toISOString(),
      payload: {},
    };

    expect(normalizedRunEventSchema.safeParse(event).success).toBe(false);
  });

  it("accepts authenticated JSON-RPC envelopes and rejects extra fields", () => {
    const request = {
      jsonrpc: "2.0",
      id: "health-1",
      method: "health.check",
      params: {},
    };

    expect(rpcRequestSchema.parse(request)).toEqual(request);
    expect(
      rpcRequestSchema.safeParse({ ...request, token: "must-not-live-here" })
        .success,
    ).toBe(false);
    expect(
      rpcAuthenticationParamsSchema.safeParse({ token: "a".repeat(43) })
        .success,
    ).toBe(true);
    expect(RPC_PROTOCOL_VERSION).toBe(1);
  });

  it("validates streamed run-event notifications", () => {
    expect(
      rpcRunEventNotificationSchema.safeParse({
        jsonrpc: "2.0",
        method: "run.event",
        params: {
          event: {
            id: randomUUID(),
            runId: randomUUID(),
            taskId: randomUUID(),
            providerId: "fake",
            sequence: 1,
            type: "run.started",
            timestamp: new Date().toISOString(),
            payload: { source: "mock" },
          },
        },
      }).success,
    ).toBe(true);
  });

  it("validates explicit provider selection and Codex configuration", () => {
    expect(
      rpcStartRunParamsSchema.parse({
        prompt: "Inspect this repository without changing it.",
        projectId: randomUUID(),
        providerId: "codex",
      }).providerId,
    ).toBe("codex");
    expect(
      rpcStartRunParamsSchema.parse({
        prompt: "Run the deterministic fixture.",
        projectId: randomUUID(),
      }).providerId,
    ).toBe("fake");
    expect(
      rpcConfigureCodexParamsSchema.safeParse({
        executablePath: "C:\\Tools\\codex.exe",
      }).success,
    ).toBe(true);
    expect(
      rpcConfigureCodexParamsSchema.safeParse({ executablePath: "" }).success,
    ).toBe(false);
  });
});
