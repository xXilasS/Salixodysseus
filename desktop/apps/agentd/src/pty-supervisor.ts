import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

const COMMAND_ENV_ALLOWLIST = [
  "APPDATA",
  "ComSpec",
  "HOME",
  "LOCALAPPDATA",
  "Path",
  "PATHEXT",
  "SystemDrive",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "windir",
] as const;

export interface PtyExecutionRequest {
  executable: string;
  args: string[];
  cwd: string;
  signal: AbortSignal;
  onOutput: (output: string) => void;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

export interface PtyExecutionResult {
  exitCode: number;
  output: string;
  truncated: boolean;
  durationMs: number;
}

interface PtyHostMessage {
  type: "ready" | "data" | "exit" | "error";
  data?: string;
  exitCode?: number;
  message?: string;
}

function cleanEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const name of COMMAND_ENV_ALLOWLIST) {
    const value = source[name];
    if (value !== undefined) {
      environment[name] = value;
    }
  }
  environment.NO_COLOR = "1";
  environment.TERM = "xterm-256color";
  return environment;
}

export function sanitizeTerminalText(input: string): string {
  return input
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function executableExtensions(source: NodeJS.ProcessEnv): string[] {
  if (process.platform !== "win32") {
    return [""];
  }
  return (source.PATHEXT ?? ".COM;.EXE")
    .split(";")
    .map((value) => value.trim().toLocaleLowerCase("en-US"))
    .filter((value) => value === ".exe" || value === ".com");
}

export function resolveExecutable(
  requested: string,
  source: NodeJS.ProcessEnv = process.env,
): string {
  const hasPathSeparator = requested.includes("/") || requested.includes("\\");
  const candidates: string[] = [];
  const extensions = executableExtensions(source);
  if (isAbsolute(requested)) {
    candidates.push(requested);
  } else if (!hasPathSeparator) {
    for (const directory of (source.Path ?? source.PATH ?? "").split(delimiter)) {
      if (!directory) {
        continue;
      }
      if (extname(requested)) {
        candidates.push(join(directory, requested));
      } else {
        candidates.push(...extensions.map((extension) => join(directory, requested + extension)));
      }
    }
  }

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    const metadata = lstatSync(candidate);
    if (!metadata.isFile() || metadata.isSymbolicLink()) {
      continue;
    }
    const canonical = realpathSync.native(candidate);
    const extension = extname(canonical).toLocaleLowerCase("en-US");
    if (process.platform !== "win32" || extensions.includes(extension)) {
      return canonical;
    }
  }
  throw new Error(`Executable was not found or is not an allowed native binary: ${requested}`);
}

function terminateProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) {
    return Promise.resolve();
  }
  if (process.platform !== "win32") {
    child.kill("SIGKILL");
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, 2_000);
    killer.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    killer.once("error", () => {
      clearTimeout(timer);
      child.kill();
      resolve();
    });
  });
}

export class PtySupervisor {
  constructor(private readonly helperPath: string) {}

  execute(request: PtyExecutionRequest): Promise<PtyExecutionResult> {
    if (request.signal.aborted) {
      return Promise.reject(new Error("Terminal command was cancelled."));
    }
    const executable = resolveExecutable(request.executable);
    const startedAt = Date.now();
    const maxOutputBytes = request.maxOutputBytes ?? 1_048_576;
    const timeoutMs = request.timeoutMs ?? 30_000;
    const helperEnvironment = cleanEnvironment(process.env);
    if (process.env.ELECTRON_RUN_AS_NODE === "1") {
      helperEnvironment.ELECTRON_RUN_AS_NODE = "1";
    }
    const child = spawn(process.execPath, [this.helperPath], {
      env: helperEnvironment,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });

    return new Promise((resolve, reject) => {
      let settled = false;
      let stdoutBuffer = "";
      let output = "";
      let outputBytes = 0;
      let truncated = false;

      const cleanup = () => {
        clearTimeout(timeout);
        request.signal.removeEventListener("abort", abort);
      };
      const finishError = async (error: Error) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        await terminateProcessTree(child);
        reject(error);
      };
      const finishSuccess = async (exitCode: number) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        await terminateProcessTree(child);
        resolve({
          exitCode,
          output,
          truncated,
          durationMs: Date.now() - startedAt,
        });
      };
      const abort = () => {
        child.stdin?.write(`${JSON.stringify({ type: "cancel" })}\n`);
        void finishError(new Error("Terminal command was cancelled."));
      };
      const timeout = setTimeout(() => {
        child.stdin?.write(`${JSON.stringify({ type: "cancel" })}\n`);
        void finishError(new Error("Terminal command exceeded its time budget."));
      }, timeoutMs);

      request.signal.addEventListener("abort", abort, { once: true });
      child.once("error", (error) => void finishError(error));
      child.once("exit", (code) => {
        if (!settled) {
          void finishError(
            new Error(`PTY helper exited unexpectedly (${code ?? "unknown"}).`),
          );
        }
      });
      child.stderr?.resume();
      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (chunk: string) => {
        stdoutBuffer += chunk;
        if (stdoutBuffer.length > 2_000_000) {
          void finishError(new Error("PTY helper output exceeded its frame limit."));
          return;
        }
        let newline = stdoutBuffer.indexOf("\n");
        while (newline >= 0) {
          const line = stdoutBuffer.slice(0, newline);
          stdoutBuffer = stdoutBuffer.slice(newline + 1);
          newline = stdoutBuffer.indexOf("\n");
          let message: PtyHostMessage;
          try {
            message = JSON.parse(line) as PtyHostMessage;
          } catch {
            void finishError(new Error("PTY helper emitted an invalid frame."));
            return;
          }
          if (message.type === "error") {
            void finishError(new Error(message.message ?? "PTY helper failed."));
            return;
          }
          if (message.type === "exit") {
            void finishSuccess(message.exitCode ?? 1);
            return;
          }
          if (message.type !== "data" || !message.data || truncated) {
            continue;
          }
          const decoded = sanitizeTerminalText(
            Buffer.from(message.data, "base64").toString("utf8"),
          );
          const remaining = maxOutputBytes - outputBytes;
          const bytes = Buffer.from(decoded, "utf8");
          const accepted = bytes.subarray(0, Math.max(0, remaining)).toString("utf8");
          if (accepted) {
            output += accepted;
            outputBytes += Buffer.byteLength(accepted, "utf8");
            request.onOutput(accepted);
          }
          if (bytes.length > remaining) {
            truncated = true;
            request.onOutput("\n[terminal output truncated]\n");
          }
        }
      });

      child.stdin?.write(
        `${JSON.stringify({
          type: "start",
          executable,
          args: request.args,
          cwd: request.cwd,
          env: cleanEnvironment(process.env),
          cols: 120,
          rows: 30,
        })}\n`,
      );
    });
  }
}
