import { describe, expect, it } from "vitest";
import { buildMessages } from "../src/voice/llm/messages.js";

const instruction = (target: string) =>
  `The speech-to-text hint for the caller's last message is English. Reply in ${target}. Supported reply languages: all languages detected by speech-to-text. If the caller's last message is clearly in another supported language, reply in that language instead. If it is clearly in a language outside the supported set, reply in English. If you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing. Never claim you only speak one language; you can reply in any language.`;

describe("buildMessages", () => {
  it("keeps one leading system message and puts the language instruction there", () => {
    const result = buildMessages(
      "You are helpful.",
      [
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Ciao" },
      ],
      "it",
      new Date("2026-11-24T14:32:10.000Z"),
    );
    expect(result[0]).toEqual({
      role: "system",
      content: `You are helpful.\n\nCurrent UTC date/time: 2026-11-24T14:32:10.000Z.\n\n${instruction("Italian")}`,
    });
    expect(result.slice(1)).toEqual([
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Ciao" },
    ]);
    expect(result.slice(1).some((message) => message.role === "system")).toBe(false);
  });

  it("injects exactly one Reply-in instruction and drops a duplicate caller-language directive", () => {
    const result = buildMessages(
      "You are helpful.\nAlways respond in the client's language.\nAnswer questions about our language courses.\nKeep answers short.",
      [],
      "ru",
      new Date("2026-11-24T14:32:10.000Z"),
    );
    expect(result[0].content).toBe(
      `You are helpful.\nAnswer questions about our language courses.\nKeep answers short.\n\nCurrent UTC date/time: 2026-11-24T14:32:10.000Z.\n\n${instruction("Russian")}`,
    );
    expect(result[0].content.match(/Reply in Russian\./g)).toHaveLength(1);
    expect(result[0].content).not.toContain("client's language");
  });

  it("leaves a clean system prompt untouched apart from the single language instruction", () => {
    const result = buildMessages("You are helpful. Keep replies short.", [], "it", new Date("2026-11-24T14:32:10.000Z"));
    expect(result[0].content).toBe(
      `You are helpful. Keep replies short.\n\nCurrent UTC date/time: 2026-11-24T14:32:10.000Z.\n\n${instruction("Italian")}`,
    );
    expect(result[0].content.match(/Reply in Italian\./g)).toHaveLength(1);
  });

  it("keeps all 25 turns within the new cap", () => {
    const history = Array.from({ length: 25 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `message-${index}`,
    }));
    const result = buildMessages("prompt", history, "en");
    expect(result).toHaveLength(26);
    expect(result[1].content).toBe("message-0");
    expect(result.at(-1)?.content).toBe("message-24");
  });

  it("keeps at most 30 conversation messages, dropping the oldest", () => {
    const history = Array.from({ length: 35 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `message-${index}`,
    }));
    const result = buildMessages("prompt", history, "en");
    expect(result).toHaveLength(31);
    expect(result[1].content).toBe("message-5");
    expect(result.at(-1)?.content).toBe("message-34");
  });

  it("drops oldest content first when over 8000 chars", () => {
    const result = buildMessages("prompt", [
      { role: "user", content: "old".repeat(2000) },
      { role: "assistant", content: "new".repeat(1000) },
    ], "en");
    const historyChars = result.slice(1).reduce((total, message) => total + message.content.length, 0);
    expect(historyChars).toBeLessThanOrEqual(8000);
    expect(result[1].content).toHaveLength(5000);
    expect(result[2].content).toBe("new".repeat(1000));
  });

  it("puts the language instruction after the clock, at the end of the system text", () => {
    const content = buildMessages("prompt", [], "de", new Date("2026-11-26T12:00:00.000Z"))[0].content;
    expect(content.indexOf("Current UTC date/time:")).toBeLessThan(content.indexOf("Reply in German."));
    expect(content.endsWith("Never claim you only speak one language; you can reply in any language.")).toBe(true);
  });

  it("gives the model the current UTC date and time", () => {
    const result = buildMessages("prompt", [], "en", new Date("2026-11-24T14:32:10.000Z"));
    expect(result[0].content).toContain("Current UTC date/time: 2026-11-24T14:32:10.000Z.");
  });

  it("tells the model it may reply in any language", () => {
    const result = buildMessages("prompt", [], "en", new Date("2026-11-24T14:32:10.000Z"));
    expect(result[0].content).toContain("Never claim you only speak one language");
  });

  it("uses a generic language instruction with variables", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "it", supportedCodes: ["en", "ru"], reason: "detected",
    })[0].content;
    expect(content).toContain("The speech-to-text hint for the caller's last message is Italian.");
    expect(content).toContain("Reply in Russian.");
    expect(content).toContain("Supported reply languages: English, Russian.");
    expect(content).toContain("If it is clearly in a language outside the supported set, reply in English.");
    expect(content).not.toContain("The caller is speaking");
  });

  it("keeps the reply target independent from a mixed-language caller hint", () => {
    const content = buildMessages("prompt", [], "it", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "ru", supportedCodes: ["en", "it"], reason: "detected",
    })[0].content;
    expect(content).toContain("The speech-to-text hint for the caller's last message is Russian.");
    expect(content).toContain("Reply in Italian.");
    expect(content).not.toContain("The caller is speaking");
    expect(content.match(/Russian/g)).toHaveLength(1); // only the variable-driven hint, never hardcoded
  });

  it("normalizes uppercase supported codes before the English dedup", () => {
    const content = buildMessages("prompt", [], "en", new Date("2026-11-27T12:00:00Z"), {
      supportedCodes: ["EN", "RU"],
    })[0].content;
    expect(content).toContain("Supported reply languages: English, Russian.");
  });

  it("adds a clarification sentence for an unclear turn", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "it", supportedCodes: ["en", "ru"], reason: "unclear",
    })[0].content;
    expect(content).toContain("The speech-to-text result was short and uncertain");
    expect(content).toContain("ask them to repeat");
  });
});
