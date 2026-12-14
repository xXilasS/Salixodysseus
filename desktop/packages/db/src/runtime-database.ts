import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { drizzle } from "drizzle-orm/node-sqlite";

export function applyMigrations(
  sqlite: DatabaseSync,
  migrationsPath: string,
): void {
  sqlite.exec(
    "CREATE TABLE IF NOT EXISTS runtime_migrations (" +
      "name TEXT PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL)",
  );
  const appliedRows = sqlite
    .prepare("SELECT name FROM runtime_migrations ORDER BY name")
    .all() as Array<{ name: string }>;
  const applied = new Set(appliedRows.map((row) => row.name));
  const migrations = readdirSync(migrationsPath)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  for (const migration of migrations) {
    if (applied.has(migration)) {
      continue;
    }

    const sql = readFileSync(resolve(migrationsPath, migration), "utf8");
    sqlite.exec("BEGIN IMMEDIATE");
    try {
      sqlite.exec(sql);
      sqlite
        .prepare(
          "INSERT INTO runtime_migrations (name, applied_at) VALUES (?, ?)",
        )
        .run(migration, new Date().toISOString());
      sqlite.exec("COMMIT");
    } catch (error) {
      sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}

export function openRuntimeDatabase(path: string, migrationsPath: string) {
  const sqlite = new DatabaseSync(path);
  sqlite.exec("PRAGMA foreign_keys = ON");
  sqlite.exec("PRAGMA busy_timeout = 5000");
  if (path !== ":memory:") {
    sqlite.exec("PRAGMA journal_mode = WAL");
  }
  applyMigrations(sqlite, migrationsPath);
  return {
    sqlite,
    db: drizzle({ client: sqlite }),
  };
}
