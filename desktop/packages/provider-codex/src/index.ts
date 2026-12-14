import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, delimiter, dirname, extname, isAbsolute, join } from "node:path";

import type { AgentProviderAdapter } from "@odysseus/runtime-core";
import {
  normalizedRunEventSchema,
  providerProbeSchema,
  startRunRequestSchema,
  type NormalizedRunEvent,
  type ProviderProbe,
  type StartRunRequest,
} from "@odysseus/runtime-protocol";

const MAX_PROBE_OUTPUT = 4_096;
const MAX_JSONL_BYTES = 4 * 1_024 * 1_024;
const MAX_JSONL_LINE_BYTES = 256 * 1_024;
const MAX_STDERR_BYTES = 64 * 1_024;
const MAX_EVENT_COUNT = 10_000;
const MAX_TEXT_BYTES = 1 * 1_024 * 1_024;
const RUN_TIMEOUT_MS = 5 * 60 * 1_000;

const CODEX_ENV_ALLOWLIST = [
  "APPDATA",
  "ComSpec",
  "HOME",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "Path",
  "PATH",
  "PATHEXT",
  "SystemDrive",
  "SystemRoot",
  "TEMP",
  "TMP",
  "USERPROFILE",
  "windir",
  "XDG_CONFIG_HOME",
] as const;

export interface ProbeCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  errorCode: string | null;
}

export type ProbeCommandRunner = (
  executable: string,
  args: string[],
) => Promise<ProbeCommandResult>;

export interface CodexProviderProbeOptions {
  commandRunner?: ProbeCommandRunner;
  explicitExecutablePath?: string | null;
  pathValue?: string;
  platform?: NodeJS.Platform;
  executableExtensions?: string[];
}

export interface CodexProviderOptions {
  executablePath: string;
  environment?: NodeJS.ProcessEnv;
  spawnProcess?: typeof spawn;
  timeoutMs?: number;
}

function bounded(value: string, maxBytes = MAX_PROBE_OUTPUT): string {
  const sanitized = sanitizeCodexText(value);
  const bytes = Buffer.from(sanitized, "utf8");
  return bytes.subarray(0, maxBytes).toString("utf8");
}

export function sanitizeCodexText(input: string): string {
  return input
    .replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, "")
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\u001b[@-_]/g, "")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

export function createCodexEnvironment(
  source: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  for (const name of CODEX_ENV_ALLOWLIST) {
    if (source[name] !== undefined) {
      environment[name] = source[name];
    }
  }
  environment.NO_COLOR = "1";
  return environment;
}

export function buildCodexExecArgs(prompt: string): string[] {
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--sandbox",
    "read-only",
    "--",
    prompt,
  ];
}

export function validateCodexExecutable(
  input: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (!isAbsolute(input)) {
    throw new Error("The Codex executable path must be absolute.");
  }
  const metadata = lstatSync(input);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error("The configured Codex executable must be a regular file.");
  }
  const canonical = realpathSync.native(input);
  if (platform === "win32") {
    if (extname(canonical).toLowerCase() !== ".exe") {
      throw new Error("Windows Codex configuration requires a native .exe file.");
    }
    if (!/^codex(?:-[a-z0-9._-]+)?\.exe$/i.test(basename(canonical))) {
      throw new Error("The configured executable is not named like an official Codex binary.");
    }
  }
  return canonical;
}

export function validateCodexPackage(
  executablePath: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "win32") return;

  const packageDirectory = dirname(executablePath);
  const requiredCompanions = [
    "codex-code-mode-host.exe",
    "codex-command-runner.exe",
    "codex-windows-sandbox-setup.exe",
  ];
  const missing = requiredCompanions.filter((name) => {
    try {
      return !statSync(join(packageDirectory, name)).isFile();
    } catch {
      return true;
    }
  });
  if (missing.length > 0) {
    throw new Error(
      `The selected Codex package is incomplete. Select codex.exe from an official package that also contains: ${missing.join(", ")}.`,
    );
  }
}

export async function runProbeCommand(
  executable: string,
  args: string[],
): Promise<ProbeCommandResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(executable, args, {
        env: createCodexEnvironment(process.env),
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      const spawnError = error as NodeJS.ErrnoException;
      resolve({
        ok: false,
        stdout: "",
        stderr: bounded(spawnError.message),
        errorCode: spawnError.code ?? null,
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer: NodeJS.Timeout | null = null;
    const finish = (result: ProbeCommandResult) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout = bounded(stdout + chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = bounded(stderr + chunk.toString("utf8"));
    });
    child.once("error", (error: NodeJS.ErrnoException) => {
      finish({
        ok: false,
        stdout,
        stderr: bounded(stderr || error.message),
        errorCode: error.code ?? null,
      });
    });
    child.once("exit", (code) => {
      finish({
        ok: code === 0,
        stdout,
        stderr,
        errorCode: code === 0 ? null : `EXIT_${code ?? "UNKNOWN"}`,
      });
    });
    timer = setTimeout(() => {
      child.kill();
      finish({
        ok: false,
        stdout,
        stderr: bounded(stderr || "Codex probe timed out."),
        errorCode: "ETIMEDOUT",
      });
    }, 4_000);
    timer.unref();
  });
}

export class CodexProviderProbe {
  private readonly commandRunner: ProbeCommandRunner;
  private readonly explicitExecutablePath: string | null;
  private readonly pathValue: string;
  private readonly platform: NodeJS.Platform;
  private readonly executableExtensions: string[];

  constructor(options: CodexProviderProbeOptions = {}) {
    this.commandRunner = options.commandRunner ?? runProbeCommand;
    this.explicitExecutablePath = options.explicitExecutablePath ?? null;
    this.pathValue = options.pathValue ?? process.env.Path ?? process.env.PATH ?? "";
    this.platform = options.platform ?? process.platform;
    this.executableExtensions =
      options.executableExtensions ??
      (this.platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""]);
  }

  async probe(): Promise<ProviderProbe> {
    let executablePath: string | null;
    try {
      executablePath = this.findExecutable();
    } catch (error) {
      return this.result({
        installed: true,
        healthy: false,
        executablePath: this.explicitExecutablePath,
        version: null,
        structuredMode: "degraded",
        nativeMode: "degraded",
        detail: error instanceof Error ? error.message : "Configured Codex executable is invalid.",
      });
    }
    if (!executablePath) {
      return this.result({
        installed: false,
        healthy: false,
        executablePath: null,
        version: null,
        structuredMode: "unsupported",
        nativeMode: "unsupported",
        detail: "Official Codex CLI was not found on the daemon PATH.",
      });
    }
    if (/\.(cmd|bat)$/i.test(executablePath)) {
      return this.result({
        installed: true,
        healthy: false,
        executablePath,
        version: null,
        structuredMode: "degraded",
        nativeMode: "degraded",
        detail:
          "A Codex command shim was found, but agentd does not launch shell scripts. Configure the official executable directly.",
      });
    }
    try {
      validateCodexPackage(executablePath, this.platform);
    } catch (error) {
      return this.result({
        installed: true,
        healthy: false,
        executablePath,
        version: null,
        structuredMode: "degraded",
        nativeMode: "degraded",
        detail:
          error instanceof Error
            ? error.message
            : "The selected Codex package is incomplete.",
      });
    }

    const versionResult = await this.commandRunner(executablePath, ["--version"]);
    if (!versionResult.ok) {
      const accessDenied = ["EACCES", "EPERM"].includes(
        versionResult.errorCode ?? "",
      );
      return this.result({
        installed: true,
        healthy: false,
        executablePath,
        version: null,
        structuredMode: "degraded",
        nativeMode: "degraded",
        detail: accessDenied
          ? "The discovered executable cannot be launched by agentd (Windows app-package access was denied). Configure a standalone official Codex CLI executable."
          : `The discovered Codex CLI could not be launched (${versionResult.errorCode ?? "unknown error"}).`,
      });
    }

    const version =
      bounded(versionResult.stdout || versionResult.stderr)
        .trim()
        .split(/\r?\n/u)[0]
        ?.slice(0, 200) || "version unavailable";
    const loginResult = await this.commandRunner(executablePath, ["login", "status"]);
    return this.result({
      installed: true,
      healthy: loginResult.ok,
      executablePath,
      version,
      structuredMode: "supported",
      nativeMode: "degraded",
      detail: loginResult.ok
        ? "Official Codex CLI and saved authentication are ready for read-only structured execution."
        : "Codex CLI runs, but saved authentication was not confirmed. Run `codex login` in your own terminal; Odysseus does not read credentials.",
    });
  }

  private result(
    input: Omit<ProviderProbe, "providerId" | "billingModes">,
  ): ProviderProbe {
    return providerProbeSchema.parse({
      providerId: "codex",
      billingModes: ["subscription"],
      ...input,
    });
  }

  private findExecutable(): string | null {
    if (this.explicitExecutablePath) {
      return validateCodexExecutable(
        this.explicitExecutablePath,
        this.platform,
      );
    }
    for (const directory of this.pathValue.split(delimiter).filter(Boolean)) {
      for (const extension of this.executableExtensions) {
        const candidate = join(
          directory.replace(/^"|"$/g, ""),
          `codex${extension}`,
        );
        try {
          if (statSync(candidate).isFile()) return candidate;
        } catch {
          // Continue probing PATH entries without exposing filesystem details.
        }
      }
    }
    return null;
  }
}

interface NormalizerState {
  turnCompleted: boolean;
  failureDetail: string | null;
  violationDetail: string | null;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown, maxBytes = 100_000): string | null {
  return typeof value === "string" ? bounded(value, maxBytes) : null;
}

export class CodexJsonlNormalizer {
  readonly state: NormalizerState = {
    turnCompleted: false,
    failureDetail: null,
    violationDetail: null,
  };
  private sequence = 0;

  constructor(
    private readonly runId: string,
    private readonly taskId: string,
  ) {}

  event(
    type: NormalizedRunEvent["type"],
    payload: Record<string, unknown>,
  ): NormalizedRunEvent {
    return normalizedRunEventSchema.parse({
      id: randomUUID(),
      runId: this.runId,
      taskId: this.taskId,
      providerId: "codex",
      sequence: (this.sequence += 1),
      type,
      timestamp: new Date().toISOString(),
      payload,
    });
  }

  normalizeLine(line: string): NormalizedRunEvent[] {
    let candidate: unknown;
    try {
      candidate = JSON.parse(line);
    } catch {
      throw new Error("Codex emitted malformed JSONL output.");
    }
    const raw = record(candidate);
    const codexType = stringValue(raw?.type, 200);
    if (!raw || !codexType) {
      throw new Error("Codex emitted an invalid JSONL event envelope.");
    }

    if (codexType === "thread.started") {
      return [
        this.event("provider.session.started", {
          sessionId: stringValue(raw.thread_id, 200),
          mode: "read-only",
        }),
      ];
    }
    if (codexType === "turn.started") return [];
    if (codexType === "turn.completed") {
      this.state.turnCompleted = true;
      const usage = record(raw.usage);
      return [
        this.event("usage.updated", {
          inputTokens: usage?.input_tokens ?? null,
          cachedInputTokens: usage?.cached_input_tokens ?? null,
          outputTokens: usage?.output_tokens ?? null,
          reasoningOutputTokens: usage?.reasoning_output_tokens ?? null,
        }),
      ];
    }
    if (codexType === "turn.failed" || codexType === "error") {
      const error = record(raw.error);
      this.state.failureDetail =
        stringValue(error?.message ?? raw.message, 2_000) ??
        "Codex reported a failed turn.";
      return [
        this.event("provider.unknown", {
          codexType,
          detail: this.state.failureDetail,
        }),
      ];
    }

    const item = record(raw.item);
    if (!codexType.startsWith("item.") || !item) {
      return [this.event("provider.unknown", { codexType })];
    }
    const itemType = stringValue(item.type, 200) ?? "unknown";
    if (itemType === "agent_message") {
      const text = stringValue(item.text, 500_000);
      return text
        ? [this.event("model.message.completed", { text, source: "ai" })]
        : [];
    }
    if (itemType === "error") {
      return [
        this.event("provider.diagnostic", {
          severity: "warning",
          detail:
            stringValue(item.message, 2_000) ??
            "Codex reported a non-fatal provider diagnostic.",
        }),
      ];
    }
    if (itemType === "reasoning" || itemType === "plan_update") {
      const text = stringValue(item.text, 100_000);
      return text
        ? [this.event("model.message.delta", { text, itemType })]
        : [this.event("provider.unknown", { codexType, itemType })];
    }
    if (itemType === "command_execution") {
      const command = stringValue(item.command, 16_000) ?? "[command unavailable]";
      if (codexType === "item.started") {
        return [
          this.event("terminal.command.started", {
            command,
            managedBy: "codex-read-only-sandbox",
          }),
        ];
      }
      if (codexType === "item.completed") {
        const output = stringValue(
          item.aggregated_output ?? item.output,
          MAX_TEXT_BYTES,
        );
        const events = output
          ? [this.event("terminal.output.delta", { output })]
          : [];
        events.push(
          this.event("terminal.command.completed", {
            command,
            status: stringValue(item.status, 200),
            exitCode: item.exit_code ?? null,
            managedBy: "codex-read-only-sandbox",
          }),
        );
        return events;
      }
    }
    if (itemType === "file_change") {
      this.state.violationDetail =
        "Codex reported a file change during an enforced read-only run.";
      return [
        this.event("file.change.detected", {
          blocked: true,
          invariant: "read-only",
        }),
      ];
    }
    return [this.event("provider.unknown", { codexType, itemType })];
  }
}

class AsyncLineQueue implements AsyncIterable<string> {
  private readonly values: string[] = [];
  private readonly waiters: Array<{
    resolve: (value: IteratorResult<string>) => void;
    reject: (error: Error) => void;
  }> = [];
  private ended = false;
  private failure: Error | null = null;

  push(value: string): void {
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve({ value, done: false });
    else this.values.push(value);
  }

  end(): void {
    this.ended = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ value: undefined, done: true });
    }
  }

  fail(error: Error): void {
    this.failure = error;
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: () => {
        const value = this.values.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.failure) return Promise.reject(this.failure);
        if (this.ended) return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) => {
          this.waiters.push({ resolve, reject });
        });
      },
    };
  }
}

async function terminateProcessTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  if (process.platform !== "win32") {
    child.kill("SIGKILL");
    return;
  }
  await new Promise<void>((resolve) => {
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

export class CodexProvider implements AgentProviderAdapter {
  readonly id = "codex" as const;
  private readonly executablePath: string;
  private readonly environment: NodeJS.ProcessEnv;
  private readonly spawnProcess: typeof spawn;
  private readonly timeoutMs: number;
  private readonly active = new Map<string, ChildProcess>();
  private readonly cancelled = new Set<string>();

  constructor(options: CodexProviderOptions) {
    this.executablePath = validateCodexExecutable(options.executablePath);
    validateCodexPackage(this.executablePath);
    this.environment = createCodexEnvironment(options.environment ?? process.env);
    this.spawnProcess = options.spawnProcess ?? spawn;
    this.timeoutMs = options.timeoutMs ?? RUN_TIMEOUT_MS;
  }

  probe(): Promise<ProviderProbe> {
    return new CodexProviderProbe({
      explicitExecutablePath: this.executablePath,
    }).probe();
  }

  async capabilities() {
    return {
      providerId: this.id,
      supportsResume: false,
      supportsNativeMode: false,
      supportsStructuredMode: true,
      supportsApprovals: false,
      permissionProfiles: ["plan" as const],
    };
  }

  async *startRun(input: StartRunRequest): AsyncIterable<NormalizedRunEvent> {
    const request = startRunRequestSchema.parse(input);
    if (request.providerId !== "codex" || request.permissionProfile !== "plan") {
      throw new Error("Codex adapter accepts only read-only plan runs.");
    }
    if (this.active.has(request.runId)) {
      throw new Error("Codex run is already active.");
    }
    const normalizer = new CodexJsonlNormalizer(request.runId, request.task.id);
    yield normalizer.event("run.started", {
      mode: "structured",
      sandbox: "read-only",
      ephemeral: true,
    });

    let child: ChildProcess;
    try {
      child = this.spawnProcess(
        this.executablePath,
        buildCodexExecArgs(request.task.prompt),
        {
          cwd: request.cwd,
          env: this.environment,
          shell: false,
          stdio: ["ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
    } catch (error) {
      yield normalizer.event("run.failed", {
        detail: error instanceof Error ? error.message : "Codex failed to launch.",
      });
      return;
    }
    this.active.set(request.runId, child);
    const lines = new AsyncLineQueue();
    let stdoutBuffer = "";
    let stdoutBytes = 0;
    let stderr = "";
    let eventCount = 0;
    let exitCode: number | null = null;
    let exitSignal: NodeJS.Signals | null = null;
    let resolveExit: (() => void) | null = null;
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve;
    });

    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk, "utf8");
      if (stdoutBytes > MAX_JSONL_BYTES) {
        lines.fail(new Error("Codex JSONL stream exceeded its total size limit."));
        void terminateProcessTree(child);
        return;
      }
      stdoutBuffer += chunk;
      let newline = stdoutBuffer.indexOf("\n");
      while (newline >= 0) {
        const line = stdoutBuffer.slice(0, newline).replace(/\r$/, "");
        stdoutBuffer = stdoutBuffer.slice(newline + 1);
        if (Buffer.byteLength(line, "utf8") > MAX_JSONL_LINE_BYTES) {
          lines.fail(new Error("Codex emitted an oversized JSONL event."));
          void terminateProcessTree(child);
          return;
        }
        if (line.trim()) lines.push(line);
        newline = stdoutBuffer.indexOf("\n");
      }
      if (Buffer.byteLength(stdoutBuffer, "utf8") > MAX_JSONL_LINE_BYTES) {
        lines.fail(new Error("Codex emitted an unterminated oversized JSONL event."));
        void terminateProcessTree(child);
      }
    });
    child.stdout?.once("end", () => {
      if (stdoutBuffer.trim()) lines.push(stdoutBuffer.replace(/\r$/, ""));
      lines.end();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr = bounded(stderr + chunk.toString("utf8"), MAX_STDERR_BYTES);
    });
    child.once("error", (error) => {
      lines.fail(error);
      resolveExit?.();
    });
    child.once("exit", (code, signal) => {
      exitCode = code;
      exitSignal = signal;
      resolveExit?.();
    });
    const timeout = setTimeout(() => {
      lines.fail(new Error("Codex read-only run exceeded its time budget."));
      void terminateProcessTree(child);
    }, this.timeoutMs);

    try {
      for await (const line of lines) {
        eventCount += 1;
        if (eventCount > MAX_EVENT_COUNT) {
          throw new Error("Codex emitted too many JSONL events.");
        }
        for (const event of normalizer.normalizeLine(line)) yield event;
        if (normalizer.state.violationDetail) {
          throw new Error(normalizer.state.violationDetail);
        }
      }
      await exited;
      if (this.cancelled.has(request.runId)) return;
      if (
        exitCode !== 0 ||
        exitSignal !== null ||
        normalizer.state.failureDetail ||
        !normalizer.state.turnCompleted
      ) {
        yield normalizer.event("run.failed", {
          detail:
            normalizer.state.failureDetail ||
            stderr ||
            `Codex exited before completing the turn (${exitCode ?? exitSignal ?? "unknown"}).`,
        });
      } else {
        yield normalizer.event("run.completed", {
          detail: "Codex read-only turn completed.",
        });
      }
    } catch (error) {
      if (!this.cancelled.has(request.runId)) {
        await terminateProcessTree(child);
        yield normalizer.event("run.failed", {
          detail: error instanceof Error ? error.message : "Codex run failed.",
        });
      }
    } finally {
      clearTimeout(timeout);
      this.active.delete(request.runId);
      this.cancelled.delete(request.runId);
      await terminateProcessTree(child);
    }
  }

  async cancelRun(runId: string): Promise<void> {
    this.cancelled.add(runId);
    const child = this.active.get(runId);
    if (child) await terminateProcessTree(child);
  }

  async dispose(): Promise<void> {
    await Promise.all(
      [...this.active.entries()].map(async ([runId, child]) => {
        this.cancelled.add(runId);
        await terminateProcessTree(child);
      }),
    );
    this.active.clear();
  }
}
