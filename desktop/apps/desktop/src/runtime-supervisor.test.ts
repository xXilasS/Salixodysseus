import { describe, expect, it } from "vitest";

import { createDaemonEnvironment } from "./runtime-supervisor.js";

describe("runtime child environment", () => {
  it("passes only required host variables and never provider credentials", () => {
    const environment = createDaemonEnvironment(
      {
        Path: "C:\\tools",
        HOME: "/home/test",
        XDG_CONFIG_HOME: "/home/test/.config",
        SystemRoot: "C:\\Windows",
        ANTHROPIC_API_KEY: "test-placeholder",
        OPENAI_API_KEY: "test-placeholder",
        GEMINI_API_KEY: "test-placeholder",
      },
      "named-pipe",
      "a".repeat(43),
    );

    expect(environment.Path).toBe("C:\\tools");
    expect(environment.HOME).toBe("/home/test");
    expect(environment.XDG_CONFIG_HOME).toBe("/home/test/.config");
    expect(environment.ODYSSEUS_AGENTD_ENDPOINT).toBe("named-pipe");
    expect(environment.ODYSSEUS_AGENTD_TOKEN).toBe("a".repeat(43));
    expect(environment.ELECTRON_RUN_AS_NODE).toBe("1");
    expect(environment.ANTHROPIC_API_KEY).toBeUndefined();
    expect(environment.OPENAI_API_KEY).toBeUndefined();
    expect(environment.GEMINI_API_KEY).toBeUndefined();
  });
});
