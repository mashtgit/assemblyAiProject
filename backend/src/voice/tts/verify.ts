// Publish-time TTS probe: a provider that rejects at call time hangs up the
// caller before any greeting, so activation must surface that failure loudly.
// Delegates to per-pipeline verify; no cross-provider logic.

import type WebSocket from "ws";
import type { TtsProvider } from "../catalog.js";
import type { TtsProviderParams } from "./shared/contract.js";
import { getAdapter } from "./registry.js";
import { verifyAaiTts } from "./pipelines/assemblyai-tts-1/verify.js";
import { verifyGeminiVertex, verifyGeminiDirect } from "./pipelines/gemini-tts/verify.js";
import { verifyGrokTts } from "./pipelines/grok-tts/verify.js";
import { verifyCartesiaTts } from "./pipelines/cartesia-tts/verify.js";

export type VerifyTtsOpts = {
  provider: TtsProvider;
  modelId: string;
  voice: string;
  language: string;
  apiKey?: string;
  aaiHost: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  // Gemini Enterprise (Vertex AI) service-account mode — no API key.
  credentials?: { client_email: string; private_key: string };
  projectId?: string;
  location?: string;
  // Provider-specific extras from TtsConfig.params (validated per adapter in Task 7).
  params?: TtsProviderParams;
};

export async function verifyTtsAccess(opts: VerifyTtsOpts): Promise<void> {
  const adapter = getAdapter(opts.provider);

  // Stub providers: fail immediately — they're not usable.
  if (!adapter.capabilities.implemented) {
    throw new Error(`${opts.provider} TTS is not implemented`);
  }

  switch (opts.provider) {
    case "assemblyai":
      await verifyAaiTts(opts);
      return;
    case "gemini":
      // Service-account (no API key): probe Gemini Enterprise generateContent.
      if (opts.credentials && opts.projectId) {
        await verifyGeminiVertex(opts);
        return;
      }
      await verifyGeminiDirect(opts);
      return;
    case "grok":
      await verifyGrokTts(opts);
      return;
    case "cartesia":
      await verifyCartesiaTts(opts);
      return;
  }
}
