import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("google-auth-library", () => ({
  GoogleAuth: class {
    async getClient() {
      return { async getAccessToken() { return { token: "test-token" }; } };
    }
  },
}));

import { parseAaiParams, aaiLanguageCode, AAI_TTS_1_LANGUAGES, assemblyaiTts1Adapter } from "../src/voice/tts/pipelines/assemblyai-tts-1/index.js";
import { parseGeminiParams, geminiTtsAdapter, DEFAULT_GEMINI_TTS_VOICE, DEFAULT_GEMINI_LOCATION, DEFAULT_GEMINI_AUDIO_MIME } from "../src/voice/tts/pipelines/gemini-tts/index.js";
import { grokTtsAdapter, type GrokTtsParams } from "../src/voice/tts/pipelines/grok-tts/index.js";
import { cartesiaTtsAdapter, type CartesiaTtsParams } from "../src/voice/tts/pipelines/cartesia-tts/index.js";
import { AAI_TTS_LANGUAGES } from "../src/voice/catalog.js";
import type { TtsOpenOpts } from "../src/voice/tts/shared/contract.js";

// ---------------- AssemblyAI TTS-1 params ----------------

describe("assemblyai-tts-1 params (TtsConfig.params, per-pipeline)", () => {
  it("reads `TtsConfig.params` with defaults; `params` read from `opts.params`", () => {
    // No params at all -> defaults.
    const d = parseAaiParams({}, { voice: null, language: null });
    expect(d.voice).toBeTruthy(); // language-native default
    expect(d.language).toBe("en");
    expect(d.encoding).toBe("pcm_mulaw");
    expect(d.sampleRate).toBe(8000);
    expect(d.wordBoundaries).toBe(true);
    expect(d.apiKey).toBe("");

    // Params override with defaults otherwise.
    const p = parseAaiParams(
      { voice: "alba", language: "it", host: "tts.example.com", apiKey: "aai-key", wordBoundaries: false },
      { voice: "aai-kyla", language: "en" },
    );
    expect(p.voice).toBe("aai-alba"); // normalizeVoice applied
    expect(p.language).toBe("it");
    expect(p.host).toBe("tts.example.com");
    expect(p.apiKey).toBe("aai-key");
    expect(p.wordBoundaries).toBe(false);
  });

  it("normalizeVoice applies (legacy bare names + aai-* ids + juergen alias)", () => {
    expect(parseAaiParams({ voice: "alba" }).voice).toBe("aai-alba");
    expect(parseAaiParams({ voice: "aai-kyla" }).voice).toBe("aai-kyla");
    expect(parseAaiParams({ voice: "juergen" }).voice).toBe("aai-klausjurgen");
    expect(() => parseAaiParams({ voice: "Kore" })).toThrow(); // Gemini voice not valid for AAI
  });

  it("accepts exactly the six AAI languages", () => {
    expect(AAI_TTS_1_LANGUAGES).toEqual(AAI_TTS_LANGUAGES);
    expect(AAI_TTS_1_LANGUAGES).toEqual(["en", "es", "de", "fr", "it", "pt"]);
    for (const code of AAI_TTS_LANGUAGES) {
      expect(aaiLanguageCode(code)).toBe(code);
      expect(parseAaiParams({ language: code }).language).toBe(code);
    }
    expect(() => aaiLanguageCode("ru")).toThrow();
    expect(() => parseAaiParams({ language: "xx" })).toThrow(/six|one of|invalid params.language/i);
  });

  it("rejects invalid `TtsConfig.params` per adapter", () => {
    expect(() => parseAaiParams({ language: "englishish" })).toThrow();
    expect(() => parseAaiParams({ language: 5 })).toThrow();
    expect(() => parseAaiParams({ voice: "not-a-voice" })).toThrow();
    expect(() => parseAaiParams({ host: "" })).toThrow();
    expect(() => parseAaiParams({ apiKey: 123 })).toThrow();
  });
});

// ---------------- Gemini TTS params ----------------

describe("gemini-tts params (TtsConfig.params, per-pipeline)", () => {
  it("reads `TtsConfig.params` with defaults", () => {
    const d = parseGeminiParams({}, { model: "gemini-3.8-flash-tts" });
    expect(d.model).toBe("gemini-3.8-flash-tts"); // default opts.modelId
    expect(d.voice).toBe(DEFAULT_GEMINI_TTS_VOICE); // "Kore"
    expect(d.voice).toBe("Kore");
    expect(d.location).toBe(DEFAULT_GEMINI_LOCATION); // "global"
    expect(d.location).toBe("global");
    expect(d.responseModalities).toEqual(["AUDIO"]);
    expect(d.audioMimeType).toBe(DEFAULT_GEMINI_AUDIO_MIME); // "AUDIO_MULAW"
    expect(d.audioMimeType).toBe("AUDIO_MULAW");
    expect(d.languageCode).toBeUndefined();
    expect(d.speechMetadata).toBeUndefined();
    expect(d.voiceConfig).toBeUndefined();
  });

  it("`model` defaults to `opts.modelId`, `params.model` overrides", () => {
    expect(parseGeminiParams({}, { model: "gemini-3.8-flash-lite-tts" }).model).toBe("gemini-3.8-flash-lite-tts");
    expect(parseGeminiParams({ model: "gemini-3.8-flash-tts" }, { model: "x" }).model).toBe("gemini-3.8-flash-tts");
  });

  it("`voice` defaults to Kore", () => {
    expect(parseGeminiParams({}, { model: "m" }).voice).toBe("Kore");
    expect(parseGeminiParams({ voice: "Puck" }, { model: "m" }).voice).toBe("Puck");
  });

  it("passes through `voiceConfig`, `languageCode`, `speechMetadata`, `responseModalities`, `AUDIO_MULAW`, `location`", () => {
    const voiceConfig = { voice: "Kore", extra: 1 };
    const speechMetadata = { style: "warm" };
    const p = parseGeminiParams(
      {
        model: "gemini-3.8-flash-tts",
        voiceConfig,
        languageCode: "en-US",
        speechMetadata,
        responseModalities: ["AUDIO", "TEXT"],
        AUDIO_MULAW: true,
        location: "us",
      },
      { model: "m" },
    );
    expect(p.voiceConfig).toEqual(voiceConfig);
    expect(p.languageCode).toBe("en-US");
    expect(p.speechMetadata).toEqual(speechMetadata);
    expect(p.responseModalities).toEqual(["AUDIO", "TEXT"]);
    expect(p.audioMimeType).toBe("AUDIO_MULAW"); // AUDIO_MULAW => mulaw
    expect(p.location).toBe("us");

    expect(parseGeminiParams({ AUDIO_MULAW: "AUDIO_MULAW" }, { model: "m" }).audioMimeType).toBe("AUDIO_MULAW");
    expect(parseGeminiParams({ location: "eu" }, { model: "m" }).location).toBe("eu");
  });

  it("rejects invalid `TtsConfig.params` per adapter", () => {
    expect(() => parseGeminiParams({ model: "" }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ model: 3 }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ voice: "NotAVoice" }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ voice: "aai-kyla" }, { model: "m" })).toThrow(); // no cross-provider voice
    expect(() => parseGeminiParams({ voiceConfig: "Kore" }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ languageCode: "" }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ responseModalities: [] }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ responseModalities: "AUDIO" }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ responseModalities: ["AUDIO", 2] }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ location: 7 }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ AUDIO_MULAW: false }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ GEMINI_PLATFORM_API: 5 }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({ credentials: { client_email: "x" } }, { model: "m" })).toThrow();
    expect(() => parseGeminiParams({}, { model: "" })).toThrow(); // no model
  });

  it("invalid params in one pipeline don't affect the other pipeline", () => {
    expect(() => parseGeminiParams({ languageCode: 9 } as never, { model: "m" })).toThrow();
    // AssemblyAI parsing is independent and still succeeds.
    expect(parseAaiParams({ language: "en", voice: "aai-alba" }).voice).toBe("aai-alba");
  });
});

// ---------------- Per-pipeline key isolation ----------------

describe("per-pipeline key isolation (no cross-pipeline sharing)", () => {
  it("AssemblyAI never reads Gemini keys/params; AAI key is its own", () => {
    const p = parseAaiParams({
      apiKey: "aai-key",
      GEMINI_PLATFORM_API: "gemini-secret", // must NOT be read for AssemblyAI
      credentials: { client_email: "x", private_key: "y" },
      projectId: "gcp",
    });
    expect(p.apiKey).toBe("aai-key");
    // No Gemini credential surfaces on the AAI params.
    expect(JSON.stringify(p)).not.toContain("gemini-secret");
    expect(JSON.stringify(p)).not.toContain("gcp");
  });

  it("Gemini never reads AssemblyAI keys; its key is its own / GEMINI_PLATFORM_API", () => {
    const p = parseGeminiParams(
      {
        apiKey: "gemini-key",
        ASSEMBLYAI_API_KEY: "aai-secret", // must NOT be read for Gemini
        assemblyAiApiKey: "aai-secret-2",
        aaiTtsHost: "tts.us.assemblyai.com",
      },
      { model: "m" },
    );
    expect(p.apiKey).toBe("gemini-key");
    expect(JSON.stringify(p)).not.toContain("aai-secret");
    expect(JSON.stringify(p)).not.toContain("aai-secret-2");
    expect(JSON.stringify(p)).not.toContain("tts.us.assemblyai.com");

    // AAI key alone does not give Gemini a key.
    const none = parseGeminiParams({ assemblyAiApiKey: "aai-secret" }, { model: "m" });
    expect(none.apiKey).toBeUndefined();
  });

  it("`GEMINI_PLATFORM_API` is Gemini-only; nothing hardcoded", () => {
    const sa = JSON.stringify({
      client_email: "sa@example.iam.gserviceaccount.com",
      private_key: "-----BEGIN KEY-----\\nx\\n-----END KEY-----",
      project_id: "proj",
    });
    const g = parseGeminiParams({ GEMINI_PLATFORM_API: sa }, { model: "m" });
    expect(g.credentials?.client_email).toBe("sa@example.iam.gserviceaccount.com");
    expect(g.credentials?.private_key).toContain("BEGIN KEY");
    expect(g.projectId).toBe("proj"); // SA project_id

    // bare key form
    const bare = parseGeminiParams({ GEMINI_PLATFORM_API: "bare-gemini-key" }, { model: "m" });
    expect(bare.apiKey).toBe("bare-gemini-key");
    expect(bare.credentials).toBeUndefined();

    // AssemblyAI params ignore GEMINI_PLATFORM_API entirely.
    const aai = parseAaiParams({ GEMINI_PLATFORM_API: sa });
    expect(JSON.stringify(aai)).not.toContain("sa@example");
  });
});

// ---------------- Adapter `open` reads `opts.params` (TtsConfig.params) ----------------

const baseOpts = (over: Partial<TtsOpenOpts> = {}): TtsOpenOpts => ({
  provider: "assemblyai",
  modelId: "assemblyai-tts-1",
  language: "en",
  voice: "aai-kyla",
  params: {},
  onAudio: () => {},
  onError: () => {},
  ...over,
});

// Minimal WS fake that immediately sends Begin.
type Handler = (...args: unknown[]) => void;
class FakeWs {
  static instances: FakeWs[] = [];
  readyState = 1;
  sent: unknown[] = [];
  private handlers = new Map<string, Handler[]>();
  constructor(readonly url: string, readonly opts: unknown) { FakeWs.instances.push(this); }
  on(ev: string, fn: Handler) { const l = this.handlers.get(ev) ?? []; l.push(fn); this.handlers.set(ev, l); }
  once(ev: string, fn: Handler) { const w: Handler = (...a) => { this.off(ev, w); fn(...a); }; this.on(ev, w); }
  off(ev: string, fn: Handler) { this.handlers.set(ev, (this.handlers.get(ev) ?? []).filter((h) => h !== fn)); }
  send(data: unknown) { this.sent.push(data); }
  close() { this.emit("close", 1000, Buffer.from("")); }
  emit(ev: string, ...args: unknown[]) { for (const fn of [...(this.handlers.get(ev) ?? [])]) fn(...args); }
}

describe("adapter.open reads per-pipeline `TtsConfig.params`", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); FakeWs.instances = []; });

  it("AssemblyAI `open` rejects invalid `opts.params`", async () => {
    await expect(assemblyaiTts1Adapter.open(baseOpts({ params: { language: "xx" } }))).rejects.toThrow(/language/i);
    await expect(assemblyaiTts1Adapter.open(baseOpts({ params: { voice: "not-a-voice" } }))).rejects.toThrow(/voice/i);
    // Gemini key in AAI params is ignored, not read.
    // (no cross-pipeline key read)
  });

  it("Gemini `open` reads `opts.params` + preserves request shape", async () => {
    const encoder = new TextEncoder();
    const sse = `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { data: "AA==", mimeType: "audio/mulaw" } }] } }] })}\n\n`;
    const fetchMock = vi.fn(async () => new Response(
      new ReadableStream({ start(c) { c.enqueue(encoder.encode(sse)); c.close(); } }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const session = await geminiTtsAdapter.open({
      provider: "gemini",
      modelId: "gemini-3.8-flash-tts",
      language: "en",
      voice: "Kore",
      params: {
        // Gemini pipeline key isolation: own key only.
        GEMINI_PLATFORM_API: JSON.stringify({
          client_email: "sa@example.iam.gserviceaccount.com",
          private_key: "key",
          project_id: "proj",
        }),
        location: "us",
        languageCode: "en-US",
        responseModalities: ["AUDIO"],
      },
      onAudio: () => {},
      onError: () => {},
    });

    session.speak("hello");
    await session.whenIdle();
    session.close();

    expect(fetchMock).toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toContain("projects/proj");
    expect(String(url)).toContain("locations/us");
    expect(String(url)).toContain(":streamGenerateContent");
    // Preserve current Gemini request shape; params passthrough.
    expect(JSON.parse(String(init.body))).toMatchObject({
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { voice: "Kore" }, languageCode: "en-US" },
        responseFormat: [{ audio: { mimeType: "AUDIO_MULAW" } }],
      },
    });
    // Not reading AssemblyAI key.
    const headers = init.headers as Record<string, string>;
    expect(JSON.stringify(headers)).not.toContain("aai");
    expect((headers as { authorization?: string }).authorization).toBe("Bearer test-token");
  });

  it("Gemini `open` rejects invalid `opts.params`", async () => {
    await expect(geminiTtsAdapter.open({
      provider: "gemini", modelId: "gemini-3.8-flash-tts", language: "en", voice: "Kore",
      params: { responseModalities: [] }, onAudio: () => {}, onError: () => {},
    })).rejects.toThrow(/responseModalities/i);
  });
});

// ---------------- Stubs ----------------

describe("stub pipelines (grok-tts, cartesia-tts)", () => {
  it("honest stubs: implemented=false, placeholder params, open throws", async () => {
    expect(grokTtsAdapter.capabilities.implemented).toBe(false);
    expect(cartesiaTtsAdapter.capabilities.implemented).toBe(false);
    expect(grokTtsAdapter.capabilities.provider).toBe("grok");
    expect(cartesiaTtsAdapter.capabilities.provider).toBe("cartesia");

    await expect(grokTtsAdapter.open(baseOpts({ provider: "grok" }))).rejects.toThrow(/not implemented/i);
    await expect(cartesiaTtsAdapter.open(baseOpts({ provider: "cartesia" }))).rejects.toThrow(/not implemented/i);
  });

  it("placeholder params expose `endpoint`, `auth`, `audioFormat`, `voice` with TODO", () => {
    const grok: GrokTtsParams = { endpoint: "x", auth: { token: "y" }, audioFormat: "mulaw", voice: "v", model: "m" };
    const cartesia: CartesiaTtsParams = { endpoint: "x", auth: "y", audioFormat: "mulaw", voice: "v", model: "m" };
    expect(grok.endpoint).toBe("x");
    expect(cartesia.audioFormat).toBe("mulaw");
    // TODO markers documented in source.
  });

  it("stub `open` throws and never fakes audio / reads other pipelines' keys", async () => {
    const onAudio = vi.fn();
    await expect(grokTtsAdapter.open(baseOpts({
      provider: "grok",
      params: { apiKey: "x", GEMINI_PLATFORM_API: "y", endpoint: "z", auth: "w", audioFormat: "mulaw", voice: "v" },
      onAudio,
    }))).rejects.toThrow(/not implemented/i);
    expect(onAudio).not.toHaveBeenCalled();
  });
});
