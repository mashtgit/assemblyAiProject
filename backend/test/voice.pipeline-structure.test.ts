import { describe, expect, it } from "vitest";
import { END_CALL_TOOL } from "../src/voice/shared/tools/index.js";
import { sharedInstructions, stripLanguageDirectives } from "../src/voice/shared/instructions/index.js";

describe("shared tools", () => {
  it("exports the end_call tool for the cascade LLM", () => {
    expect(END_CALL_TOOL.type).toBe("function");
    expect(END_CALL_TOOL.function.name).toBe("end_call");
    expect(END_CALL_TOOL.function.description).toContain("End the phone call");
  });
});

describe("shared instructions", () => {
  it("strips a competing caller-language directive from the tenant prompt", () => {
    expect(stripLanguageDirectives("You are helpful.\nAlways respond in the client's language.\nKeep answers short."))
      .toBe("You are helpful.\nKeep answers short.");
  });

  it("emits the exact shared sentences for both language modes", () => {
    const auto = sharedInstructions({
      detected: "Russian",
      answerMode: false,
      fallbackName: "English",
      target: "Russian",
      supportedList: "all languages detected by speech-to-text",
    });
    expect(auto.hint).toBe("The speech-to-text hint for the caller's last message is Russian; it may be wrong. Trust the caller's actual words over the hint.");
    expect(auto.unclear).toBe("If that language is unclear, reply in Russian.");
    expect(auto.supported).toBe("Supported reply languages: all languages detected by speech-to-text.");
    expect(auto.outside).toBe("If the caller's last message is clearly in a language outside the supported set, reply in English.");
    expect(auto.garbled).toBe("If the words look garbled or you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing.");
    expect(auto.concise).toBe("Keep spoken replies concise — usually one or two sentences — and expand only when the caller asks for detail.");

    const pinned = sharedInstructions({
      detected: null,
      answerMode: true,
      fallbackName: "English",
      target: "Russian",
      supportedList: "English, Spanish",
    });
    expect(pinned.hint).toBe("No speech-to-text language hint was available; judge the caller's language from their words.");
    expect(pinned.unclear).toBe("If that language is unclear, reply in English.");
    expect(pinned.supported).toBe("Supported reply languages: English, Spanish.");
  });
});
