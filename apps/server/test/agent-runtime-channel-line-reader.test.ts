import { describe, expect, it } from "vitest";
import { lineReader, MAX_CHANNEL_LINE_BYTES } from "../src/agent-runtime/channel-protocol.js";

describe("runtime channel line reader", () => {
  it("keeps a character whole when a chunk ends inside it", () => {
    const lines: string[] = [];
    const read = lineReader(
      (line) => lines.push(line),
      () => {
        throw new Error("no overflow expected");
      },
    );
    const bytes = Buffer.from(`${JSON.stringify({ text: "미리보기 서버를 띄웠습니다." })}\n`);
    // "띄" is three bytes; cut after its first byte, then after its second.
    const cut = bytes.indexOf(Buffer.from("띄")) + 1;
    read(bytes.subarray(0, cut));
    read(bytes.subarray(cut, cut + 1));
    read(bytes.subarray(cut + 1));
    expect(lines).toEqual(['{"text":"미리보기 서버를 띄웠습니다."}']);
  });

  it("still splits lines and ends an oversize one", () => {
    const lines: string[] = [];
    let overflowed = false;
    const read = lineReader(
      (line) => lines.push(line),
      () => {
        overflowed = true;
      },
    );
    read("a\n\nb\nc");
    read("\n");
    expect(lines).toEqual(["a", "b", "c"]);
    read(Buffer.from("가".repeat(MAX_CHANNEL_LINE_BYTES / 3 + 1)));
    expect(overflowed).toBe(true);
  });
});
