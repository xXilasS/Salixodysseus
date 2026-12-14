import { RPC_PROTOCOL_VERSION } from "@odysseus/runtime-protocol";

import { AgentDaemon } from "./daemon.js";

export async function serveFromEnvironment(): Promise<AgentDaemon> {
  const endpoint = process.env.ODYSSEUS_AGENTD_ENDPOINT;
  const token = process.env.ODYSSEUS_AGENTD_TOKEN;
  const databasePath = process.env.ODYSSEUS_RUNTIME_DB_PATH;
  const migrationsPath = process.env.ODYSSEUS_MIGRATIONS_PATH;
  const ptyHostPath = process.env.ODYSSEUS_PTY_HOST_PATH;
  delete process.env.ODYSSEUS_AGENTD_TOKEN;

  if (!endpoint || !token || !databasePath || !migrationsPath || !ptyHostPath) {
    throw new Error(
      "The authenticated runtime paths and token are required.",
    );
  }

  const daemon = new AgentDaemon({
    endpoint,
    token,
    databasePath,
    migrationsPath,
    ptyHostPath,
  });
  await daemon.start();
  process.stdout.write(
    `${JSON.stringify({
      type: "agentd.ready",
      protocolVersion: RPC_PROTOCOL_VERSION,
      endpoint,
    })}\n`,
  );

  let stopping = false;
  const shutdown = () => {
    if (stopping) {
      return;
    }
    stopping = true;
    void daemon.stop().finally(() => {
      process.exitCode = 0;
    });
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
  return daemon;
}
