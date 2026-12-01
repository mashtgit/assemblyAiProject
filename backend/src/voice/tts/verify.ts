// Publish-time TTS probe: a provider that rejects at call time hangs up the
// caller before any greeting, so activation must surface that failure loudly.
// Delegates to per-pipeline verify; no cross-provider logic. Per-pipeline params
// come from `TtsConfig.params`; each adapter validates its own params (Task 7).

import type WebSocket from "ws";
import type { TtsProvider } from "../catalog.js";
import type { TtsProviderParams } from "./shared/contract.js";
import { getAdapter } from "./registry.js";
import { verifyAaiTts } from "./pipelines/assemblyai-tts-1/verify.js";
import { parseAaiParams } from "./pipelines/assemblyai-tts-1/params.js";
import { verifyGeminiVertex, verifyGeminiDirect } from "./pipelines/gemini-tts/verify.js";
import { parseGeminiParams } from "./pipelines/gemini-tts/params.js";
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

  const params = opts.params ?? {};

  switch (opts.provider) {
    case "assemblyai": {
      // AssemblyAI key = global config.assemblyAiApiKey (caller-injected `apiKey`); never a Gemini key.
      // Validate + read `TtsConfig.params` (`voice`,`language`,six languages,host,apiKey) with defaults.
      const p = parseAaiParams(params, {
        voice: opts.voice,
        language: opts.language,
        host: opts.aaiHost,
        apiKey: opts.apiKey ?? "",
      });
      await verifyAaiTts({
        ...opts,
        voice: p.voice,
        language: p.language,
        aaiHost: p.host || opts.aaiHost,
        apiKey: p.apiKey || opts.apiKey,
      });
      return;
    }
    case "gemini": {
      // Gemini key = GEMINI_PLATFORM_API (config.geminiPlatformApiKeyJson SA / geminiPlatformApiKey)
      // or this pipeline's params; never AssemblyAI keys; per-pipeline.
      const g = parseGeminiParams(params, { model: opts.modelId, voice: opts.voice, location: opts.location });
      const credentials = opts.credentials ?? g.credentials;
      const projectId = opts.projectId ?? g.projectId;
      const apiKey = opts.apiKey ?? g.apiKey;
      // Service-account (no API key): probe Gemini Enterprise generateContent.
      if (credentials && projectId) {
        await verifyGeminiVertex({
          ...opts,
          modelId: g.model,
          voice: g.voice,
          location: g.location,
          credentials,
          projectId,
        });
        return;
      }
      await verifyGeminiDirect({
        ...opts,
        modelId: g.model,
        voice: g.voice,
        apiKey,
      });
      return;
    }
    case "grok":
      await verifyGrokTts(opts);
      return;
    case "cartesia":
      await verifyCartesiaTts(opts);
      return;
  }
}
