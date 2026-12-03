import { geminiInstructions } from "./instructions.js";

export const geminiPipeline = {
  id: "custom/gemini",
  provider: "gemini",
  languageMode: "auto",
  instructions: geminiInstructions,
} as const;
