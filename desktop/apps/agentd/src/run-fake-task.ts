import { randomUUID } from "node:crypto";

import { FakeProvider } from "@odysseus/provider-fake";
import type { NormalizedRunEvent } from "@odysseus/runtime-protocol";

export async function runFakeTask(
  prompt: string,
  cwd: string,
): Promise<NormalizedRunEvent[]> {
  const provider = new FakeProvider();
  const events: NormalizedRunEvent[] = [];

  for await (const event of provider.startRun({
    task: {
      id: randomUUID(),
      projectId: randomUUID(),
      title: "Agentd foundation check",
      prompt,
      acceptanceCriteria: [
        "Emit schema-valid events.",
        "Stop at the approval boundary.",
      ],
      createdAt: new Date().toISOString(),
    },
    runId: randomUUID(),
    providerId: "fake",
    cwd,
    billingMode: "mock",
    permissionProfile: "plan",
  })) {
    events.push(event);
  }

  await provider.dispose();
  return events;
}
