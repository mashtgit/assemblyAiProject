import { describe, expect, it } from "vitest";
import { END_CALL_TOOL } from "../src/voice/shared/tools/index.js";
import { sharedInstructions, stripLanguageDirectives } from "../src/voice/shared/instructions/index.js";
import { aaiPipeline } from "../src/voice/pipelines/aai/index.js";
import { geminiPipeline } from "../src/voice/pipelines/custom/gemini/index.js";
import { grokPipeline } from "../src/voice/pipelines/custom/grok/index.js";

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

describe("pipeline aai", () => {
  it("declares the pinned AssemblyAI TTS contract", () => {
    expect(aaiPipeline.id).toBe("aai");
    expect(aaiPipeline.provider).toBe("assemblyai");
    expect(aaiPipeline.languageMode).toBe("pinned");
  });

  it("emits the exact pipeline-1 reply rule, capability and leading tags", () => {
    const specific = aaiPipeline.instructions({
      detected: null,
      answerMode: true,
      fallbackName: "English",
      target: "Russian",
      supportedList: "English, Spanish, German, French, Italian, Portuguese",
    });
    expect(specific.replyRule).toBe("Reply ONLY in one of: English, Spanish, German, French, Italian, Portuguese. If the caller speaks anything else, reply in English in that language; translate their meaning instead of using their language.");
    expect(specific.capability).toBe("You can reply in any of the supported listed languages.");
    expect(specific.tags).toEqual([
      "Start your reply with the language tag for the language you use: [en], [es], [de], [fr], [it] or [pt].",
      "Put the tag first, before any words.",
    ]);
  });
});

describe("pipeline custom/gemini", () => {
  it("declares the auto custom-TTS contract", () => {
    expect(geminiPipeline.id).toBe("custom/gemini");
    expect(geminiPipeline.provider).toBe("gemini");
    expect(geminiPipeline.languageMode).toBe("auto");
  });

  it("emits the exact pipeline-2 reply rule and capability with no tags", () => {
    const specific = geminiPipeline.instructions({
      detected: null,
      answerMode: false,
      fallbackName: "English",
      target: "Russian",
      supportedList: "all languages detected by speech-to-text",
    });
    expect(specific.replyRule).toBe("Reply in the language the caller actually used in their last message.");
    expect(specific.capability).toBe("Never claim you only speak one language; you can reply in any language.");
    expect(specific.tags).toEqual([]);
  });
});

describe("pipeline custom/grok stub", () => {
  it("declares a planned descriptor with no instructions", () => {
    expect(grokPipeline).toEqual({
      id: "custom/grok",
      provider: "grok",
      languageMode: "auto",
      status: "planned",
    });
  });
});
