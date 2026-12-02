import { StringDecoder } from "node:string_decoder";

/**
 * Serialize a single strict JSONL record terminated by LF (`\n`).
 * Per Pi 1.7.0 docs/rpc.md, JSONL framing is strictly LF-only;
 * U+2028 and U+2029 inside JSON strings are valid and never split records.
 */
export function serializeJsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * Attach an LF-only JSONL reader to a Node.js readable stream.
 * Intentionally avoids `node:readline`, which splits on U+2028/U+2029.
 */
export function attachJsonlLineReader(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void
): () => void {
  const decoder = new StringDecoder("utf8");
  let buffer = "";

  const emitLine = (line: string) => {
    onLine(line.endsWith("\r") ? line.slice(0, -1) : line);
  };

  const onData = (chunk: Buffer | string) => {
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    let start = 0;
    for (let newlineIndex = text.indexOf("\n"); newlineIndex !== -1; newlineIndex = text.indexOf("\n", start)) {
      const line = buffer + text.slice(start, newlineIndex);
      buffer = "";
      start = newlineIndex + 1;
      emitLine(line);
    }
    buffer += text.slice(start);
  };

  const onEnd = () => {
    const line = buffer + decoder.end();
    buffer = "";
    if (line.length > 0) {
      emitLine(line);
    }
  };

  stream.on("data", onData);
  stream.on("end", onEnd);

  return () => {
    stream.off("data", onData);
    stream.off("end", onEnd);
  };
}
