import { describe, expect, it } from "vitest";

import { secureWebPreferences } from "./security.js";

describe("desktop renderer boundary", () => {
  it("keeps Node and insecure content out of the renderer", () => {
    const preferences = secureWebPreferences("preload.js");

    expect(preferences).toMatchObject({
      preload: "preload.js",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    });
    expect(Object.isFrozen(preferences)).toBe(true);
  });
});
