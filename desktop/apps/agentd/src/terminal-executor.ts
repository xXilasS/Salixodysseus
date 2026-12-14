import type { ProposedActionExecutor } from "@odysseus/runtime-core";
import type {
  ExecutionResult,
  ProposedAction,
} from "@odysseus/runtime-protocol";

import { PtySupervisor } from "./pty-supervisor.js";
import { assertExistingPathInsideWorkspace } from "./workspace-security.js";

export interface TerminalExecutorOptions {
  helperPath: string;
  canonicalWorkspaceRoot: string;
  signal: AbortSignal;
  onStarted: (executable: string, args: string[]) => void;
  onOutput: (output: string) => void;
  onCompleted: (input: {
    exitCode: number;
    truncated: boolean;
    durationMs: number;
  }) => void;
}

export class TerminalProposalExecutor implements ProposedActionExecutor {
  private readonly terminal: PtySupervisor;

  constructor(private readonly options: TerminalExecutorOptions) {
    this.terminal = new PtySupervisor(options.helperPath);
  }

  async execute(proposal: ProposedAction): Promise<ExecutionResult> {
    if (proposal.action !== "run_command") {
      return {
        ok: false,
        message: `The ${proposal.action} action is not enabled in this milestone.`,
        artifactIds: [],
      };
    }
    const cwd = assertExistingPathInsideWorkspace(
      this.options.canonicalWorkspaceRoot,
      proposal.params.cwd,
    );
    if (cwd !== this.options.canonicalWorkspaceRoot) {
      return {
        ok: false,
        message: "This milestone only permits commands at the trusted workspace root.",
        artifactIds: [],
      };
    }
    if (
      proposal.providerId === "fake" &&
      (proposal.source !== "mock" ||
        proposal.params.executable !== "node" ||
        proposal.params.args.length !== 1 ||
        proposal.params.args[0] !== "--version")
    ) {
      return {
        ok: false,
        message: "The fake provider may execute only its deterministic Node version check.",
        artifactIds: [],
      };
    }

    this.options.onStarted(proposal.params.executable, proposal.params.args);
    const result = await this.terminal.execute({
      executable: proposal.params.executable,
      args: proposal.params.args,
      cwd,
      signal: this.options.signal,
      onOutput: this.options.onOutput,
      timeoutMs: 30_000,
      maxOutputBytes: 1_048_576,
    });
    this.options.onCompleted(result);
    return {
      ok: result.exitCode === 0,
      message:
        result.exitCode === 0
          ? "Approved terminal command completed."
          : `Approved terminal command exited with code ${result.exitCode}.`,
      artifactIds: [],
    };
  }
}
