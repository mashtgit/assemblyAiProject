import { aaiInstructions } from "./instructions.js";

export const aaiPipeline = {
  id: "aai",
  provider: "assemblyai",
  languageMode: "pinned",
  instructions: aaiInstructions,
} as const;
