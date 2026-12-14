import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function generateRpcToken(): string {
  return randomBytes(32).toString("base64url");
}

export function createRpcEndpoint(instanceId = randomUUID()): string {
  const safeId = instanceId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeId) {
    throw new Error("RPC instance ID must contain a safe character.");
  }

  if (process.platform === "win32") {
    return `\\\\.\\pipe\\odysseus-agentd-${safeId}`;
  }

  const uid = typeof process.getuid === "function" ? process.getuid() : "user";
  return join(tmpdir(), `odysseus-agentd-${uid}-${safeId}.sock`);
}
