import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  buildCodexExecArgs,
  CodexJsonlNormalizer,
  CodexProviderProbe,
  createCodexEnvironment,
  validateCodexPackage,
} from "./index.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function codexExecutable(): string {
  const directory = join(tmpdir(), `odysseus-codex-${randomUUID()}`);
  temporaryDirectories.push(directory);
  mkdirSync(directory, { recursive: true });
  const executable = join(directory, "codex.exe");
  writeFileSync(executable, "fixture");
  writeFileSync(join(directory, "codex-code-mode-host.exe"), "fixture");
  writeFileSync(join(directory, "codex-command-runner.exe"), "fixture");
  writeFileSync(join(directory, "codex-windows-sandbox-setup.exe"), "fixture");
  return executable;
}

describe("Codex read-only adapter contract", () => {
  it("builds only the documented JSONL, ephemeral, read-only invocation", () => {
    expect(buildCodexExecArgs("Inspect this repository.")).toEqual([
      "exec",
      "--json",
      "--ephemeral",
      "--sandbox",
      "read-only",
      "--",
      "Inspect this repository.",
    ]);
  });

  it("prevents a task prompt from being interpreted as a Codex option", () => {
    const args = buildCodexExecArgs("--dangerously-bypass-approvals-and-sandbox");
    expect(args.at(-2)).toBe("--");
    expect(args.at(-1)).toBe("--dangerously-bypass-approvals-and-sandbox");
  });

  it("strips API keys and daemon tokens from the Codex process", () => {
    expect(
      createCodexEnvironment({
        ComSpec: "C:\\Windows\\System32\\cmd.exe",
        Path: "C:\\tools",
        USERPROFILE: "C:\\Users\\test",
        OPENAI_API_KEY: "test-placeholder",
        CODEX_API_KEY: "test-placeholder",
        ODYSSEUS_AGENTD_TOKEN: "must-not-pass",
      }),
    ).toEqual({
      ComSpec: "C:\\Windows\\System32\\cmd.exe",
      Path: "C:\\tools",
      USERPROFILE: "C:\\Users\\test",
      NO_COLOR: "1",
    });
  });

  it("rejects an incomplete Windows package before a paid run starts", () => {
    const directory = join(tmpdir(), `odysseus-codex-incomplete-${randomUUID()}`);
    temporaryDirectories.push(directory);
    mkdirSync(directory, { recursive: true });
    const executable = join(directory, "codex.exe");
    writeFileSync(executable, "fixture");

    expect(() => validateCodexPackage(executable, "win32")).toThrow(
      "codex-code-mode-host.exe",
    );
  });

  it("probes an explicitly configured native CLI and saved login", async () => {
    const executablePath = codexExecutable();
    const calls: string[][] = [];
    const probe = new CodexProviderProbe({
      explicitExecutablePath: executablePath,
      platform: "win32",
      commandRunner: async (_executable, args) => {
        calls.push(args);
        return args[0] === "--version"
          ? {
              ok: true,
              stdout: "codex-cli 1.2.3\n",
              stderr: "",
              errorCode: null,
            }
          : {
              ok: true,
              stdout: "Logged in using ChatGPT\n",
              stderr: "",
              errorCode: null,
            };
      },
    });

    await expect(probe.probe()).resolves.toMatchObject({
      providerId: "codex",
      installed: true,
      healthy: true,
      executablePath,
      version: "codex-cli 1.2.3",
      structuredMode: "supported",
    });
    expect(calls).toEqual([["--version"], ["login", "status"]]);
  });

  it("normalizes documented thread, command, message, usage, and ordering", () => {
    const normalizer = new CodexJsonlNormalizer(randomUUID(), randomUUID());
    const events = [
      ...normalizer.normalizeLine(
        JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
      ),
      ...normalizer.normalizeLine(
        JSON.stringify({
          type: "item.started",
          item: {
            id: "item-1",
            type: "command_execution",
            command: "git status --short",
            status: "in_progress",
          },
        }),
      ),
      ...normalizer.normalizeLine(
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "item-1",
            type: "command_execution",
            command: "git status --short",
            aggregated_output: " M src/index.ts\n",
            exit_code: 0,
            status: "completed",
          },
        }),
      ),
      ...normalizer.normalizeLine(
        JSON.stringify({
          type: "item.completed",
          item: {
            id: "item-2",
            type: "agent_message",
            text: "Repository inspection complete.",
          },
        }),
      ),
      ...normalizer.normalizeLine(
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 100,
            cached_input_tokens: 50,
            output_tokens: 20,
            reasoning_output_tokens: 5,
          },
        }),
      ),
    ];

    expect(events.map((event) => event.type)).toEqual([
      "provider.session.started",
      "terminal.command.started",
      "terminal.output.delta",
      "terminal.command.completed",
      "model.message.completed",
      "usage.updated",
    ]);
    expect(events.map((event) => event.sequence)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(normalizer.state.turnCompleted).toBe(true);
  });

  it("fails closed when Codex reports a file change in read-only mode", () => {
    const normalizer = new CodexJsonlNormalizer(randomUUID(), randomUUID());
    const events = normalizer.normalizeLine(
      JSON.stringify({
        type: "item.completed",
        item: { id: "item-3", type: "file_change", status: "completed" },
      }),
    );

    expect(events[0]).toMatchObject({
      type: "file.change.detected",
      payload: { blocked: true, invariant: "read-only" },
    });
    expect(normalizer.state.violationDetail).toContain("read-only");
  });

  it("normalizes a non-fatal Codex error item as a provider diagnostic", () => {
    const normalizer = new CodexJsonlNormalizer(randomUUID(), randomUUID());
    const events = normalizer.normalizeLine(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "item-error",
          type: "error",
          message: "A companion executable was unavailable.",
        },
      }),
    );

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "provider.diagnostic",
      payload: {
        severity: "warning",
        detail: "A companion executable was unavailable.",
      },
    });
  });

  it("rejects malformed and oversized-untrusted event envelopes", () => {
    const normalizer = new CodexJsonlNormalizer(randomUUID(), randomUUID());
    expect(() => normalizer.normalizeLine("not-json")).toThrow(
      "malformed JSONL",
    );
    expect(() => normalizer.normalizeLine(JSON.stringify({ item: {} }))).toThrow(
      "invalid JSONL event envelope",
    );
  });
});
