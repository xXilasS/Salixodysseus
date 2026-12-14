import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, relative, resolve, sep } from "node:path";

export class WorkspaceSecurityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspaceSecurityError";
  }
}

function comparisonPath(path: string): string {
  const normalized = resolve(path).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? normalized.toLocaleLowerCase("en-US") : normalized;
}

export function canonicalizeWorkspaceRoot(inputPath: string): {
  canonicalPath: string;
  name: string;
} {
  const requested = resolve(inputPath);
  let rootStat;
  let canonicalPath: string;
  try {
    rootStat = lstatSync(requested);
    canonicalPath = realpathSync.native(requested);
  } catch {
    throw new WorkspaceSecurityError("The selected workspace does not exist.");
  }
  if (!rootStat.isDirectory()) {
    throw new WorkspaceSecurityError("The selected workspace is not a directory.");
  }
  if (rootStat.isSymbolicLink()) {
    throw new WorkspaceSecurityError(
      "Symbolic-link and junction workspace roots cannot be trusted.",
    );
  }
  if (comparisonPath(requested) !== comparisonPath(canonicalPath)) {
    throw new WorkspaceSecurityError(
      "Workspace aliases through symbolic links or junctions cannot be trusted.",
    );
  }
  return {
    canonicalPath,
    name: basename(canonicalPath) || canonicalPath,
  };
}

export function assertExistingPathInsideWorkspace(
  canonicalRoot: string,
  candidatePath: string,
): string {
  const root = realpathSync.native(canonicalRoot);
  const candidate = realpathSync.native(candidatePath);
  const candidateStat = statSync(candidate);
  if (!candidateStat) {
    throw new WorkspaceSecurityError("The requested workspace path is unavailable.");
  }
  const relativePath = relative(root, candidate);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new WorkspaceSecurityError(
      "The requested path escapes the trusted workspace root.",
    );
  }
  return candidate;
}
