import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  normalizedRunEventSchema,
  proposedActionSchema,
  type StartRunRequest,
} from "@odysseus/runtime-protocol";

import { FakeProvider } from "./index.js";

function request(prompt: string): StartRunRequest {
  return {
    task: {
      id: randomUUID(),
      projectId: randomUUID(),
      title: "Fake provider contract",
      prompt,
      acceptanceCriteria: ["Emit only schema-valid events."],
      createdAt: new Date().toISOString(),
    },
    runId: randomUUID(),
    providerId: "fake",
    cwd: "C:\\workspace",
    billingMode: "mock",
    permissionProfile: "plan",
  };
}

describe("fake provider", () => {
  it("is always clearly mock-labeled and schema valid", async () => {
    const provider = new FakeProvider();
    const events = [];

    for await (const event of provider.startRun(request("Check the runtime."))) {
      events.push(event);
    }

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(normalizedRunEventSchema.safeParse(event).success).toBe(true);
    }

    const approval = events.find((event) => event.type === "approval.required");
    const proposal = approval?.payload.proposal;
    const parsed = proposedActionSchema.parse(proposal);
    expect(parsed.source).toBe("mock");
    expect(parsed.summary).toContain("[MOCK]");
  });

  it("uses clarify as a non-executable escape hatch", () => {
    const provider = new FakeProvider();
    const proposal = provider.propose(request("This is ambiguous; clarify."));

    expect(proposal.action).toBe("clarify");
    expect(proposal.source).toBe("mock");
    expect(proposal.summary).toContain("[MOCK]");
  });
});
