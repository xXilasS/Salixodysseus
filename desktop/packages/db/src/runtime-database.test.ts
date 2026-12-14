import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { openRuntimeDatabase } from "./runtime-database.js";

const temporaryDirectories: string[] = [];
const migrationsPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../drizzle",
);

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("runtime database", () => {
  it("applies the initial migration exactly once", () => {
    const directory = mkdtempSync(join(tmpdir(), "odysseus-runtime-"));
    temporaryDirectories.push(directory);
    const path = join(directory, "runtime.db");

    const first = openRuntimeDatabase(path, migrationsPath);
    const firstMigrations = first.sqlite
      .prepare("SELECT name FROM runtime_migrations")
      .all();
    first.sqlite.close();

    const second = openRuntimeDatabase(path, migrationsPath);
    const table = second.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'approval_requests'",
      )
      .get();
    const secondMigrations = second.sqlite
      .prepare("SELECT name FROM runtime_migrations")
      .all();
    second.sqlite.close();

    expect(firstMigrations).toHaveLength(2);
    expect(secondMigrations).toHaveLength(2);
    expect(table).toEqual({ name: "approval_requests" });
  });

  it("enforces foreign keys", () => {
    const database = openRuntimeDatabase(":memory:", migrationsPath);

    expect(() =>
      database.sqlite
        .prepare(
          "INSERT INTO tasks " +
            "(id, project_id, title, prompt, acceptance_criteria_json, status, created_at, updated_at) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "task-1",
          "missing-project",
          "Title",
          "Prompt",
          "[]",
          "queued",
          new Date().toISOString(),
          new Date().toISOString(),
        ),
    ).toThrow();

    database.sqlite.close();
  });
});
