import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { attachJsonlLineReader, serializeJsonLine } from "../../src/pi/jsonl.js";

describe("strict LF-only JSONL framing", () => {
  it("preserves U+2028 and U+2029 inside JSON strings and handles CRLF + split UTF-8 chunks", () => {
    const stream = new PassThrough();
    const lines: string[] = [];
    const detach = attachJsonlLineReader(stream, (line) => lines.push(line));

    const payload1 = { type: "message_update", text: "第一行\u2028第二行\u2029第三行🚀" };
    const payload2 = { type: "agent_settled", aborted: false };

    const raw1 = Buffer.from(serializeJsonLine(payload1), "utf8");
    const raw2 = Buffer.from(`${JSON.stringify(payload2)}\r\n`, "utf8");

    // Split in the middle of a multi-byte emoji UTF-8 sequence
    const splitPoint = raw1.indexOf("🚀") + 2;
    stream.write(raw1.subarray(0, splitPoint));
    stream.write(raw1.subarray(splitPoint));
    stream.write(raw2.subarray(0, 10));
    stream.write(raw2.subarray(10));
    stream.end();
    detach();

    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]!)).toEqual(payload1);
    expect(JSON.parse(lines[1]!)).toEqual(payload2);
  });
});
