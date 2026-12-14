import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  assertExistingPathInsideWorkspace,
  canonicalizeWorkspaceRoot,
  WorkspaceSecurityError,
} from "./workspace-security.js";

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryWorkspace(): string {
  const directory = mkdtempSync(join(tmpdir(), "odysseus-workspace-"));
  temporaryDirectories.push(directory);
  return directory;
}

describe("workspace security", () => {
  it("canonicalizes a real directory", () => {
    const directory = temporaryWorkspace();
    const result = canonicalizeWorkspaceRoot(directory);
    expect(result.canonicalPath).toBe(directory);
  });

  it("rejects a symbolic-link or junction root", () => {
    const parent = temporaryWorkspace();
    const target = join(parent, "target");
    const alias = join(parent, "alias");
    mkdirSync(target);
    symlinkSync(target, alias, process.platform === "win32" ? "junction" : "dir");

    expect(() => canonicalizeWorkspaceRoot(alias)).toThrow(
      WorkspaceSecurityError,
    );
  });

  it("rejects an existing path outside the canonical root", () => {
    const root = temporaryWorkspace();
    const outside = temporaryWorkspace();
    expect(() => assertExistingPathInsideWorkspace(root, outside)).toThrow(
      "escapes the trusted workspace",
    );
  });
});
