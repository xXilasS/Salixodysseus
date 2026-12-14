import { createConnection, type Socket } from "node:net";

import {
  rpcAuthenticationParamsSchema,
  rpcAuthenticationResultSchema,
  rpcNotificationSchema,
  rpcResponseSchema,
  type RpcId,
  type RpcNotification,
} from "@odysseus/runtime-protocol";
import type { ZodType } from "zod";

import { RpcRemoteError } from "./errors.js";
import {
  attachJsonLineReader,
  DEFAULT_MAX_FRAME_BYTES,
  writeJsonLine,
} from "./framing.js";

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timeout: ReturnType<typeof setTimeout>;
}

export interface LocalRpcClientOptions {
  endpoint: string;
  token: string;
  requestTimeoutMs?: number;
  maxFrameBytes?: number;
}

export type RpcNotificationListener = (
  notification: RpcNotification,
) => void;

export class LocalRpcClient {
  readonly endpoint: string;
  readonly token: string;
  readonly requestTimeoutMs: number;
  readonly maxFrameBytes: number;

  private socket: Socket | null = null;
  private nextId = 1;
  private authenticated = false;
  private readonly pending = new Map<RpcId, PendingRequest>();
  private readonly listeners = new Set<RpcNotificationListener>();

  constructor(options: LocalRpcClientOptions) {
    rpcAuthenticationParamsSchema.parse({ token: options.token });
    this.endpoint = options.endpoint;
    this.token = options.token;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.maxFrameBytes = options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  }

  async connect(): Promise<void> {
    if (this.socket) {
      throw new Error("RPC client is already connected.");
    }

    const socket = createConnection(this.endpoint);
    this.socket = socket;
    this.attach(socket);

    try {
      await new Promise<void>((resolve, reject) => {
        const onConnect = () => {
          socket.off("error", onError);
          resolve();
        };
        const onError = (error: Error) => {
          socket.off("connect", onConnect);
          reject(error);
        };
        socket.once("connect", onConnect);
        socket.once("error", onError);
      });

      const result = await this.sendRequest(
        "rpc.authenticate",
        { token: this.token },
        rpcAuthenticationResultSchema,
      );
      this.authenticated = result.authenticated;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  request<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: ZodType<T>,
  ): Promise<T> {
    if (!this.authenticated) {
      return Promise.reject(new Error("RPC client is not authenticated."));
    }
    return this.sendRequest(method, params, resultSchema);
  }

  onNotification(listener: RpcNotificationListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  close(): void {
    const socket = this.socket;
    this.socket = null;
    this.authenticated = false;
    socket?.destroy();
    this.rejectPending(new Error("RPC connection closed."));
  }

  private sendRequest<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: ZodType<T>,
  ): Promise<T> {
    const socket = this.socket;
    if (!socket || socket.destroyed) {
      return Promise.reject(new Error("RPC client is not connected."));
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC request timed out: ${method}`));
      }, this.requestTimeoutMs);

      this.pending.set(id, {
        resolve: (value) => {
          const parsed = resultSchema.safeParse(value);
          if (!parsed.success) {
            reject(new Error(`RPC result failed validation: ${method}`));
            return;
          }
          resolve(parsed.data);
        },
        reject,
        timeout,
      });

      const written = writeJsonLine(socket, {
        jsonrpc: "2.0",
        id,
        method,
        params,
      });
      if (!written) {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(new Error("RPC connection is not writable."));
      }
    });
  }

  private attach(socket: Socket): void {
    socket.on("close", () => {
      if (this.socket === socket) {
        this.socket = null;
        this.authenticated = false;
      }
      this.rejectPending(new Error("RPC connection closed."));
    });
    socket.on("error", (error) => this.rejectPending(error));

    attachJsonLineReader(
      socket,
      (frame) => this.receive(frame),
      () => {
        this.rejectPending(new Error("RPC frame exceeds the configured limit."));
        socket.destroy();
      },
      this.maxFrameBytes,
    );
  }

  private receive(frame: string): void {
    let candidate: unknown;
    try {
      candidate = JSON.parse(frame);
    } catch {
      this.close();
      return;
    }

    const notification = rpcNotificationSchema.safeParse(candidate);
    if (notification.success) {
      for (const listener of this.listeners) {
        listener(notification.data);
      }
      return;
    }

    const response = rpcResponseSchema.safeParse(candidate);
    if (!response.success || response.data.id === null) {
      return;
    }
    const pending = this.pending.get(response.data.id);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timeout);
    this.pending.delete(response.data.id);

    if ("error" in response.data) {
      pending.reject(new RpcRemoteError(response.data.error));
    } else {
      pending.resolve(response.data.result);
    }
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}
