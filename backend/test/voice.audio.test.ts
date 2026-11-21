import { describe, expect, it } from "vitest";
import { MulawChunker } from "../src/voice/audio.js";

const frame = (byte: number) => Buffer.alloc(160, byte).toString("base64");

describe("MulawChunker", () => {
  it("turns five 20 ms Twilio frames into one 100 ms chunk", () => {
    const chunker = new MulawChunker();
    const out = [0, 1, 2, 3, 4].flatMap((i) => chunker.push(frame(i)));
    expect(out).toHaveLength(1);
    expect(out[0]).toHaveLength(800);
    expect(out[0][0]).toBe(0);
    expect(out[0][799]).toBe(4);
  });

  it("keeps a partial chunk until flush", () => {
    const chunker = new MulawChunker();
    expect(chunker.push(frame(1))).toHaveLength(0);
    expect(chunker.flush()).toHaveLength(160);
    expect(chunker.flush()).toBeNull();
  });
});
