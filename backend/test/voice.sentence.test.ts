import { describe, expect, it } from "vitest";
import { SentenceSplitter, sanitizeForSpeech, speechChunks } from "../src/voice/sentence.js";

describe("sentence splitter", () => {
  it("emits complete sentences as the LLM streams", () => {
    const s = new SentenceSplitter();
    expect(s.push("Hello there. How can ")).toEqual(["Hello there."]);
    expect(s.push("I help?")).toEqual([]);
    expect(s.flush()).toEqual(["How can I help?"]);
  });

  it("does not split abbreviations or initials", () => {
    const s = new SentenceSplitter();
    expect(s.push("Call Dr. Smith now. ")).toEqual(["Call Dr. Smith now."]);
    expect(s.push("Ask J. Doe tomorrow. ")).toEqual(["Ask J. Doe tomorrow."]);
  });

  it("caps long sentences for low first-audio latency", () => {
    const long = `${"word ".repeat(50)}. `;
    const out = new SentenceSplitter().push(long);
    expect(out.length).toBeGreaterThan(1);
    expect(out.every((chunk) => chunk.length <= 160)).toBe(true);
  });
});

describe("sanitizeForSpeech", () => {
  it("removes markdown and URLs", () => {
    expect(sanitizeForSpeech("**Hi** [link](https://x.example) `code`")).toBe("Hi link code");
  });

  it("speechChunks handles text without final punctuation", () => {
    expect(speechChunks("Hello there")).toEqual(["Hello there"]);
  });
});
