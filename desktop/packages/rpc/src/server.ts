import { timingSafeEqual } from "node:crypto";
import { createServer, type Server, type Socket } from "node:net";
import { unlinkSync } from "node:fs";

import {
  RPC_PROTOCOL_VERSION,
  rpcAuthenticationParamsSchema,
  rpcRequestSchema,
  type RpcId,
  type RpcNotification,
  type RpcRequest,
} from "@odysseus/runtime-protocol";

import { RPC_ERROR_CODES, RpcMethodError } from "./errors.js";
import {
  attachJsonLineReader,
  DEFAULT_MAX_FRAME_BYTES,
  writeJsonLine,
} from "./framing.js";

export interface RpcServerContext {
  readonly socket: Socket;
  notify(method: string, params: Record<string, unknown>): boolean;
}

export type RpcRequestHandler = (
  method: string,
  params: Record<string, unknown>,
  context: RpcServerContext,
) => Promise<unknown>;

export interface LocalRpcServerOptions {
  endpoint: string;
  token: string;
  handler: RpcRequestHandler;
  maxFrameBytes?: number;
}

function tokensMatch(actual: string, expected: string): boolean {
  const actualBytes = Buffer.from(actual, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return (
    actualBytes.length === expectedBytes.length &&
    timingSafeEqual(actualBytes, expectedBytes)
  );
}

function requestIdFromUnknown(value: unknown): RpcId | null {
  if (typeof value !== "object" || value === null || !("id" in value)) {
    return null;
  }
  const id = value.id;
  if (typeof id === "string" && id.length > 0 && id.length <= 128) {
    return id;
  }
  if (typeof id === "number" && Number.isSafeInteger(id)) {
    return id;
  }
  return null;
}

export class LocalRpcServer {
  readonly endpoint: string;
  readonly token: string;
  readonly maxFrameBytes: number;

  private readonly handler: RpcRequestHandler;
  private readonly sockets = new Set<Socket>();
  private server: Server | null = null;

  constructor(options: LocalRpcServerOptions) {
    rpcAuthenticationParamsSchema.parse({ token: options.token });
    this.endpoint = options.endpoint;
    this.token = options.token;
    this.handler = options.handler;
    this.maxFrameBytes =
      options.maxFrameBytes ?? DEFAULT_MAX_FRAME_BYTES;
  }

  async start(): Promise<void> {
    if (this.server) {
      throw new Error("RPC server is already running.");
    }

    const server = createServer((socket) => this.accept(socket));
    this.server = server;

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        server.off("listening", onListening);
        this.server = null;
        reject(error);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(this.endpoint);
    });
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const socket of this.sockets) {
      socket.destroy();
    }
    this.sockets.clear();

    if (server) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }

    if (process.platform !== "win32") {
      try {
        unlinkSync(this.endpoint);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "ENOENT") {
          throw error;
        }
      }
    }
  }

  private accept(socket: Socket): void {
    this.sockets.add(socket);
    let authenticated = false;
    let processing = Promise.resolve();

    const context: RpcServerContext = {
      socket,
      notify: (method, params) => {
        const notification: RpcNotification = {
          jsonrpc: "2.0",
          method,
          params,
        };
        return writeJsonLine(socket, notification);
      },
    };

    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => {
      // The peer observes transport errors; keep the local daemon alive.
    });

    attachJsonLineReader(
      socket,
      (frame) => {
        processing = processing
          .then(async () => {
            let candidate: unknown;
            try {
              candidate = JSON.parse(frame);
            } catch {
              this.writeError(socket, null, RPC_ERROR_CODES.parseError, "Parse error");
              return;
            }

            const parsed = rpcRequestSchema.safeParse(candidate);
            if (!parsed.success) {
              this.writeError(
                socket,
                requestIdFromUnknown(candidate),
                RPC_ERROR_CODES.invalidRequest,
                "Invalid request",
              );
              return;
            }

            const request = parsed.data;
            if (!authenticated) {
              authenticated = this.authenticate(socket, request);
              return;
            }

            if (request.method === "rpc.authenticate") {
              this.writeError(
                socket,
                request.id,
                RPC_ERROR_CODES.alreadyAuthenticated,
                "Connection is already authenticated",
              );
              return;
            }

            await this.dispatch(socket, request, context);
          })
          .catch(() => {
            this.writeError(
              socket,
              null,
              RPC_ERROR_CODES.internalError,
              "Internal error",
            );
          });
      },
      () => {
        this.writeError(
          socket,
          null,
          RPC_ERROR_CODES.invalidRequest,
          "Frame exceeds the configured limit",
        );
        socket.end();
      },
      this.maxFrameBytes,
    );
  }

  private authenticate(socket: Socket, request: RpcRequest): boolean {
    if (request.method !== "rpc.authenticate") {
      this.writeError(
        socket,
        request.id,
        RPC_ERROR_CODES.authenticationRequired,
        "Authentication required",
      );
      return false;
    }

    const params = rpcAuthenticationParamsSchema.safeParse(request.params);
    if (!params.success || !tokensMatch(params.data.token, this.token)) {
      this.writeError(
        socket,
        request.id,
        RPC_ERROR_CODES.unauthorized,
        "Authentication failed",
      );
      socket.end();
      return false;
    }

    writeJsonLine(socket, {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        authenticated: true,
        protocolVersion: RPC_PROTOCOL_VERSION,
      },
    });
    return true;
  }

  private async dispatch(
    socket: Socket,
    request: RpcRequest,
    context: RpcServerContext,
  ): Promise<void> {
    try {
      const result = await this.handler(request.method, request.params, context);
      writeJsonLine(socket, { jsonrpc: "2.0", id: request.id, result });
    } catch (error) {
      if (error instanceof RpcMethodError) {
        this.writeError(
          socket,
          request.id,
          error.code,
          error.message,
          error.data,
        );
        return;
      }
      this.writeError(
        socket,
        request.id,
        RPC_ERROR_CODES.internalError,
        "Internal error",
      );
    }
  }

  private writeError(
    socket: Socket,
    id: RpcId | null,
    code: number,
    message: string,
    data?: unknown,
  ): void {
    const error = data === undefined ? { code, message } : { code, message, data };
    writeJsonLine(socket, { jsonrpc: "2.0", id, error });
  }
}
