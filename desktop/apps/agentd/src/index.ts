import { runFakeTask } from "./run-fake-task.js";

async function main(): Promise<void> {
  if (process.argv.includes("--serve")) {
    const { serveFromEnvironment } = await import("./serve.js");
    await serveFromEnvironment();
    return;
  }

  const prompt =
    process.argv.slice(2).join(" ").trim() ||
    "Check the runtime through the deterministic fake provider.";
  const events = await runFakeTask(prompt, process.cwd());

  for (const event of events) {
    process.stdout.write(JSON.stringify(event) + "\n");
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Agent daemon failed.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
