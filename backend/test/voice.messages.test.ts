import { describe, expect, it } from "vitest";
import { buildMessages } from "../src/voice/llm/messages.js";

const instruction = (target: string, detected: string | null = null) =>
  [
    detected
      ? `The speech-to-text hint for the caller's last message is ${detected}; it may be wrong. Trust the caller's actual words over the hint.`
      : "No speech-to-text language hint was available; judge the caller's language from their words.",
    "Reply in the language the caller actually used in their last message.",
    `If that language is unclear, reply in ${target}.`,
    "Supported reply languages: all languages detected by speech-to-text.",
    "If the caller's last message is clearly in a language outside the supported set, reply in English.",
    "If the words look garbled or you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing.",
    "Keep spoken replies concise — usually one or two sentences — and expand only when the caller asks for detail.",
    "Never claim you only speak one language; you can reply in any language.",
  ].join(" ");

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

  it("injects exactly one language instruction and drops a duplicate caller-language directive", () => {
    const result = buildMessages(
      "You are helpful.\nAlways respond in the client's language.\nAnswer questions about our language courses.\nKeep answers short.",
      [],
      "ru",
      new Date("2026-11-24T14:32:10.000Z"),
    );
    expect(result[0].content).toBe(
      `You are helpful.\nAnswer questions about our language courses.\nKeep answers short.\n\nCurrent UTC date/time: 2026-11-24T14:32:10.000Z.\n\n${instruction("Russian")}`,
    );
    expect(result[0].content.match(/Russian/g)).toHaveLength(1);
    expect(result[0].content).not.toContain("client's language");
  });

  it("leaves a clean system prompt untouched apart from the single language instruction", () => {
    const result = buildMessages("You are helpful. Keep replies short.", [], "it", new Date("2026-11-24T14:32:10.000Z"));
    expect(result[0].content).toBe(
      `You are helpful. Keep replies short.\n\nCurrent UTC date/time: 2026-11-24T14:32:10.000Z.\n\n${instruction("Italian")}`,
    );
    expect(result[0].content.match(/Italian/g)).toHaveLength(1);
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
    expect(content.indexOf("Current UTC date/time:")).toBeLessThan(content.indexOf("If that language is unclear, reply in German."));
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

  it("tells the model to keep spoken replies concise without a token cap", () => {
    const content = buildMessages("prompt", [], "en", new Date("2026-11-24T14:32:10.000Z"))[0].content;
    expect(content).toContain("Keep spoken replies concise — usually one or two sentences");
    expect(content).toContain("expand only when the caller asks for detail");
  });

  it("uses a generic language instruction with variables", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "it", supportedCodes: ["en", "ru"],
    })[0].content;
    expect(content).toContain("The speech-to-text hint for the caller's last message is Italian; it may be wrong.");
    expect(content).toContain("Trust the caller's actual words over the hint.");
    expect(content).toContain("If that language is unclear, reply in Russian.");
    expect(content).toContain("Supported reply languages: English, Russian.");
    expect(content).toContain("If the caller's last message is clearly in a language outside the supported set, reply in English.");
  });

  it("keeps the reply target independent from a mixed-language caller hint", () => {
    const content = buildMessages("prompt", [], "it", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "ru", supportedCodes: ["en", "it"],
    })[0].content;
    expect(content).toContain("The speech-to-text hint for the caller's last message is Russian");
    expect(content).toContain("If that language is unclear, reply in Italian.");
    expect(content).not.toContain("The caller is speaking");
    expect(content.match(/Russian/g)).toHaveLength(1); // only the variable-driven hint, never hardcoded
  });

  it("normalizes uppercase supported codes before the English dedup", () => {
    const content = buildMessages("prompt", [], "en", new Date("2026-11-27T12:00:00Z"), {
      supportedCodes: ["EN", "RU"],
    })[0].content;
    expect(content).toContain("Supported reply languages: English, Russian.");
  });

  it("omits the hint when the detected code is unknown", () => {
    const content = buildMessages("prompt", [], "en", new Date("2026-11-27T12:00:00Z"), {
      detectedCode: "zz",
    })[0].content;
    expect(content).toContain("No speech-to-text language hint was available");
    expect(content).not.toContain("hint for the caller's last message is English");
  });

  it("pipeline 1: restricts LLM output to the pinned adapter languages and translates to en", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-12-02T11:08:00Z"), {
      detectedCode: "ru",
      supportedCodes: [],
      answerLanguages: ["en", "es", "de", "fr", "it", "pt"],
      answerFallbackLanguage: "en",
    })[0].content;
    expect(content).toContain("Reply ONLY in one of: English, Spanish, German, French, Italian, Portuguese.");
    expect(content).toContain("If the caller speaks anything else, reply in English in that language; translate their meaning");
    expect(content).toContain("If that language is unclear, reply in English.");
    expect(content).toContain("You can reply in any of the supported listed languages.");
    expect(content).not.toContain("Never claim you only speak one language");
    expect(content).not.toContain("Reply in the language the caller actually used");
  });

  it("pipeline 1: asks the model to declare the reply language as a leading tag", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-12-02T11:08:00Z"), {
      answerLanguages: ["en", "es", "de", "fr", "it", "pt"],
      answerFallbackLanguage: "en",
    })[0].content;
    expect(content).toContain("Start your reply with the language tag for the language you use: [en], [es], [de], [fr], [it] or [pt].");
    expect(content).toContain("Put the tag first, before any words.");
  });

  it("pipeline 2 (Gemini): no answerLanguages -> instruction unchanged", () => {
    const content = buildMessages("prompt", [], "ru", new Date("2026-12-02T11:08:00Z"), {
      detectedCode: "ru",
      supportedCodes: [],
    })[0].content;
    expect(content).toBe(`prompt\n\nCurrent UTC date/time: 2026-12-02T11:08:00.000Z.\n\n${instruction("Russian", "Russian")}`);
  });
});
