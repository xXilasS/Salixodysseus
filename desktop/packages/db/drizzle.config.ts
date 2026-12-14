import { defineConfig } from "drizzle-kit";

export default defineConfig({
  out: "./drizzle",
  schema: "./src/schema.ts",
  dialect: "sqlite",
  dbCredentials: {
    url: process.env.ODYSSEUS_RUNTIME_DB ?? "../../data/runtime.db",
  },
});
