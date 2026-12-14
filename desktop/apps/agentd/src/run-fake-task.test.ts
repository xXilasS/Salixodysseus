import { describe, expect, it } from "vitest";

import { runFakeTask } from "./run-fake-task.js";

describe("agentd fake vertical slice", () => {
  it("stops at a durable approval boundary", async () => {
    const events = await runFakeTask("Check the runtime.", "C:\\workspace");

    expect(events.map((event) => event.type)).toEqual([
      "run.started",
      "model.message.completed",
      "approval.required",
      "run.awaiting_approval",
    ]);
    expect(events.at(-1)?.payload).toHaveProperty("proposalId");
  });
});
