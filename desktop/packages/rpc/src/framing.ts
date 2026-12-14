import type { Socket } from "node:net";

export const DEFAULT_MAX_FRAME_BYTES = 1_048_576;

export function attachJsonLineReader(
  socket: Socket,
  onFrame: (frame: string) => void,
  onFrameTooLarge: () => void,
  maxFrameBytes = DEFAULT_MAX_FRAME_BYTES,
): void {
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    buffer += chunk;

    while (true) {
      const newline = buffer.indexOf("\n");
      if (newline === -1) {
        if (Buffer.byteLength(buffer, "utf8") > maxFrameBytes) {
          buffer = "";
          onFrameTooLarge();
        }
        return;
      }

      const frame = buffer.slice(0, newline).replace(/\r$/, "");
      buffer = buffer.slice(newline + 1);
      if (Buffer.byteLength(frame, "utf8") > maxFrameBytes) {
        buffer = "";
        onFrameTooLarge();
        return;
      }
      if (frame.trim()) {
        onFrame(frame);
      }
    }
  });
}

export function writeJsonLine(socket: Socket, value: unknown): boolean {
  if (socket.destroyed || !socket.writable) {
    return false;
  }
  return socket.write(`${JSON.stringify(value)}\n`);
}
