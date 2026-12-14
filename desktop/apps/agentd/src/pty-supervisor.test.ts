import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  PtySupervisor,
  resolveExecutable,
  sanitizeTerminalText,
} from "./pty-supervisor.js";

describe("PTY supervisor boundaries", () => {
  const ptyHostPath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../dist/pty-host.cjs",
  );
  it("resolves a native executable without invoking a shell", () => {
    expect(resolveExecutable("node").toLocaleLowerCase("en-US")).toMatch(
      /node(?:\.exe)?$/,
    );
  });

  it("rejects shell command strings", () => {
    expect(() => resolveExecutable("node --version")).toThrow(
      "not found or is not an allowed native binary",
    );
  });

  it("neutralizes terminal control sequences before UI streaming", () => {
    expect(
      sanitizeTerminalText("\u001b[31mred\u001b[0m\u001b]0;secret\u0007\n"),
    ).toBe("red\n");
  });

  it("cancels the PTY helper and its descendant process tree", async () => {
    const controller = new AbortController();
    const terminal = new PtySupervisor(ptyHostPath);
    let childPid: number | null = null;
    const childCode = "setInterval(() => undefined, 1000)";
    const parentCode =
      "const {spawn}=require('node:child_process');" +
      `const child=spawn(process.execPath,['-e',${JSON.stringify(childCode)}],{stdio:'ignore'});` +
      "console.log('CHILD_PID:'+child.pid);setInterval(() => undefined, 1000);";

    const execution = terminal.execute({
      executable: "node",
      args: ["-e", parentCode],
      cwd: process.cwd(),
      signal: controller.signal,
      onOutput(output) {
        const match = /CHILD_PID:(\d+)/.exec(output);
        if (match?.[1]) {
          childPid = Number(match[1]);
          controller.abort();
        }
      },
      timeoutMs: 10_000,
    });

    await expect(execution).rejects.toThrow("cancelled");
    expect(childPid).not.toBeNull();
    await new Promise<void>((resolveDelay) => setTimeout(resolveDelay, 250));
    expect(() => process.kill(childPid as unknown as number, 0)).toThrow();
  }, 15_000);
});
