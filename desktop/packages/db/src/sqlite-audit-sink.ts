import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

import type { AuditSink } from "@odysseus/runtime-core";
import {
  auditRecordSchema,
  type AuditRecord,
} from "@odysseus/runtime-protocol";

function canonicalJson(value: unknown): string {
  if (value === undefined) {
    return "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([left], [right]) => left.localeCompare(right),
    );
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) as string;
}

export class SqliteAuditSink implements AuditSink {
  constructor(private readonly sqlite: DatabaseSync) {}

  async append(input: AuditRecord): Promise<void> {
    const record = auditRecordSchema.parse(input);
    this.sqlite.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.sqlite
        .prepare("SELECT record_hash FROM audit_records ORDER BY rowid DESC LIMIT 1")
        .get() as { record_hash: string } | undefined;
      const previousHash = previous?.record_hash ?? null;
      const hashInput = canonicalJson({
        ...record,
        previousHash,
      });
      const recordHash = createHash("sha256").update(hashInput).digest("hex");
      this.sqlite
        .prepare(
          "INSERT INTO audit_records " +
            "(id, type, proposal_id, actor_id, metadata_json, previous_hash, record_hash, timestamp) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          record.id,
          record.type,
          record.proposalId,
          record.actorId,
          canonicalJson(record.metadata),
          previousHash,
          recordHash,
          record.timestamp,
        );
      this.sqlite.exec("COMMIT");
    } catch (error) {
      this.sqlite.exec("ROLLBACK");
      throw error;
    }
  }
}
