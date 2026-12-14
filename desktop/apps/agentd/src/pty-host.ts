import * as pty from "node-pty";

interface StartMessage {
  type: "start";
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

let terminal: pty.IPty | null = null;
let buffer = "";

function send(message: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function fail(error: unknown): void {
  send({
    type: "error",
    message: error instanceof Error ? error.message : "PTY host failed.",
  });
}

function start(message: StartMessage): void {
  if (terminal) {
    throw new Error("PTY host accepts only one command.");
  }
  terminal = pty.spawn(message.executable, message.args, {
    name: "xterm-256color",
    cols: message.cols,
    rows: message.rows,
    cwd: message.cwd,
    env: message.env,
  });
  terminal.onData((data) => {
    const encoded = Buffer.from(data, "utf8").toString("base64");
    send({ type: "data", data: encoded });
  });
  terminal.onExit(({ exitCode, signal }) => {
    send({ type: "exit", exitCode, signal });
    terminal = null;
  });
  send({ type: "ready", pid: terminal.pid });
}

function handleLine(line: string): void {
  const input = JSON.parse(line) as Record<string, unknown>;
  if (input.type === "cancel") {
    terminal?.kill();
    return;
  }
  if (input.type !== "start") {
    throw new Error("Unknown PTY host message.");
  }
  start(input as unknown as StartMessage);
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  if (buffer.length > 2_000_000) {
    fail(new Error("PTY host input exceeded its limit."));
    return;
  }
  let newline = buffer.indexOf("\n");
  while (newline >= 0) {
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    if (line) {
      try {
        handleLine(line);
      } catch (error) {
        fail(error);
      }
    }
    newline = buffer.indexOf("\n");
  }
});
process.stdin.resume();

process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
