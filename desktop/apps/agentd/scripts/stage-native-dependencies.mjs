import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const distRoot = resolve(packageRoot, "dist");

function assertInsideDist(target) {
  const candidate = relative(distRoot, target);
  if (
    candidate === "" ||
    candidate === ".." ||
    candidate.startsWith(`..${sep}`) ||
    isAbsolute(candidate)
  ) {
    throw new Error(`Refusing to stage outside the agentd dist directory: ${target}`);
  }
}

function replaceDirectory(source, target) {
  assertInsideDist(target);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  cpSync(source, target, { recursive: true });
}

const nodePtyRoot = dirname(require.resolve("node-pty/package.json"));
replaceDirectory(nodePtyRoot, resolve(distRoot, "node_modules", "node-pty"));

const migrationsRoot = resolve(packageRoot, "..", "..", "packages", "db", "drizzle");
replaceDirectory(migrationsRoot, resolve(distRoot, "drizzle"));
