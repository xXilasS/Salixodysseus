import type { RpcErrorObject } from "@odysseus/runtime-protocol";

export const RPC_ERROR_CODES = Object.freeze({
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
  unauthorized: -32001,
  alreadyAuthenticated: -32002,
  authenticationRequired: -32003,
  requestCancelled: -32004,
});

export class RpcMethodError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "RpcMethodError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

export class RpcRemoteError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: RpcErrorObject) {
    super(error.message);
    this.name = "RpcRemoteError";
    this.code = error.code;
    if (error.data !== undefined) {
      this.data = error.data;
    }
  }
}
