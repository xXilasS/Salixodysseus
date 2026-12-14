import { createConnection, type Socket } from "node:net";
import { randomUUID } from "node:crypto";

import {
  RPC_PROTOCOL_VERSION,
  rpcHealthResultSchema,
  rpcResponseSchema,
} from "@odysseus/runtime-protocol";
import { z } from "zod";
import { describe, expect, it } from "vitest";

import { LocalRpcClient } from "./client.js";
import { createRpcEndpoint, generateRpcToken } from "./endpoint.js";
import { RPC_ERROR_CODES, RpcMethodError, RpcRemoteError } from "./errors.js";
import { LocalRpcServer } from "./server.js";

async function connectRaw(endpoint: string): Promise<Socket> {
  const socket = createConnection(endpoint);
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  return socket;
}

function nextLine(socket: Socket): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = "";
    socket.setEncoding("utf8");
    const onData = (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline !== -1) {
        cleanup();
        resolve(buffer.slice(0, newline));
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Socket closed before a complete frame arrived."));
    };
    const cleanup = () => {
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    };
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onClose);
  });
}

function testServer(endpoint: string, token: string): LocalRpcServer {
  return new LocalRpcServer({
    endpoint,
    token,
    handler: async (method, params, context) => {
      if (method === "health.check") {
        return {
          service: "odysseus-agentd",
          protocolVersion: RPC_PROTOCOL_VERSION,
          pid: process.pid,
          startedAt: new Date().toISOString(),
        };
      }
      if (method === "test.notify") {
        context.notify("test.event", { value: params.value });
        return { accepted: true };
      }
      throw new RpcMethodError(
        RPC_ERROR_CODES.methodNotFound,
        "Method not found",
      );
    },
  });
}

describe("authenticated local RPC transport", () => {
  it("authenticates, validates results, and carries notifications", async () => {
    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const server = testServer(endpoint, token);
    const client = new LocalRpcClient({ endpoint, token });
    await server.start();

    try {
      await client.connect();
      const health = await client.request(
        "health.check",
        {},
        rpcHealthResultSchema,
      );
      expect(health.service).toBe("odysseus-agentd");

      const notification = new Promise<string>((resolve) => {
        const unsubscribe = client.onNotification((message) => {
          if (message.method === "test.event") {
            unsubscribe();
            resolve(String(message.params.value));
          }
        });
      });
      await client.request(
        "test.notify",
        { value: "streamed" },
        z.object({ accepted: z.literal(true) }),
      );
      await expect(notification).resolves.toBe("streamed");
    } finally {
      client.close();
      await server.stop();
    }
  });

  it("rejects an incorrect token without exposing the expected token", async () => {
    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const wrongToken = generateRpcToken();
    const server = testServer(endpoint, token);
    const client = new LocalRpcClient({ endpoint, token: wrongToken });
    await server.start();

    try {
      let failure: unknown;
      try {
        await client.connect();
      } catch (error) {
        failure = error;
      }
      expect(failure).toBeInstanceOf(RpcRemoteError);
      expect((failure as RpcRemoteError).code).toBe(
        RPC_ERROR_CODES.unauthorized,
      );
      expect((failure as Error).message).not.toContain(token);
    } finally {
      client.close();
      await server.stop();
    }
  });

  it("requires authentication and accepts a fragmented handshake frame", async () => {
    const endpoint = createRpcEndpoint(randomUUID());
    const token = generateRpcToken();
    const server = testServer(endpoint, token);
    await server.start();
    const socket = await connectRaw(endpoint);

    try {
      const rejectedLine = nextLine(socket);
      socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "health.check", params: {} })}\n`,
      );
      const rejected = rpcResponseSchema.parse(
        JSON.parse(await rejectedLine),
      );
      expect("error" in rejected && rejected.error.code).toBe(
        RPC_ERROR_CODES.authenticationRequired,
      );

      const handshake = `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "rpc.authenticate",
        params: { token },
      })}\n`;
      const acceptedLine = nextLine(socket);
      const midpoint = Math.floor(handshake.length / 2);
      socket.write(handshake.slice(0, midpoint));
      socket.write(handshake.slice(midpoint));
      const accepted = rpcResponseSchema.parse(JSON.parse(await acceptedLine));
      expect("result" in accepted).toBe(true);
    } finally {
      socket.destroy();
      await server.stop();
    }
  });
});
