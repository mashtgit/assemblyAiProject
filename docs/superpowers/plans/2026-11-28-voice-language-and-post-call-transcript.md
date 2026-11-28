# Voice Language Policy and Post-Call Transcript Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the reply language follow the caller's actual words instead of an unreliable STT label, keep replies concise without a hard token cap, and replace the Deepgram `multi` post-call transcript with AssemblyAI batch STT 3.7 multichannel.

**Architecture:** The realtime STT transcript text becomes authoritative. A deterministic script detector (Cyrillic, kana, hangul, Han, Greek, Arabic, Hebrew, Devanagari, Thai, Latin) overrides a detected language whose script contradicts the text; the LLM instruction tells the model to trust the words over the hint and only falls back to the selected language when the words are unclear. Post-call, the recording callback downloads the dual-channel MP3 from Twilio, uploads it to AssemblyAI, submits `assemblyai-stt-3-7` with `multichannel: true`, polls, and stores segments mapped channel 1 = customer, channel 2 = agent. Twilio's Deepgram transcription is no longer submitted for new calls; its webhook remains as a legacy path that only fills empty transcript rows.

**Tech Stack:** TypeScript, Fastify, Prisma, Vitest, Twilio Voice v3, AssemblyAI batch STT REST API.

**Spec:** `docs/voice-runtime.md` (authoritative runtime description) plus the 2026-11-28 call analysis (Railway logs `call28.jsonl`, `call26.jsonl` and the Twilio recordings).

## Global Constraints

- `Agent.languageCodes` remains the supported reply set; no STT `language_codes` steering is sent (`languageCodes: []` in `byoBridge.ts`).
- `previous_context_n_turns=1` stays; do not change `AAI_STT_MODE` without a live A/B call.
- No hard `max_tokens` reduction: the default 400 stays; conciseness is a prompt rule only.
- Keep the raw caller transcript and `language_confidence` in `byo language decision` logs for diagnosis.
- Post-call recording layout is fixed: channel 1 = customer, channel 2 = agent (verified by live control call).
- All new code must pass `npm test`, `npx tsc --noEmit --skipLibCheck`, and `npm run build` in `backend/`.

## Review Focus

- A script-mismatched label with high confidence (e.g. German label on Cyrillic text) must never make the LLM reply in the wrong language.
- A short low-confidence but readable utterance (e.g. Italian at 0.401) must not be turned into a repeat request.
- A mono or missing-channel recording must not be labeled as if both speakers were separated.
- A late legacy Twilio transcript must not overwrite a better AssemblyAI transcript.
- A failed AAI upload/submit/poll must not tear down the call or lose the existing call row; it logs and leaves the recording SID for retry.

---

### Task 1: Script-aware language policy and LLM instruction

**Files:**
- Modify: `backend/src/voice/language.ts`
- Modify: `backend/src/voice/llm/messages.ts`
- Modify: `backend/src/voice/byoBridge.ts`
- Test: `backend/test/voice.language.test.ts`
- Test: `backend/test/voice.messages.test.ts`
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Produces: `export type Script = "latin" | "cyrillic" | "greek" | "arabic" | "hebrew" | "devanagari" | "thai" | "hangul" | "kana" | "han";`
- Produces: `export function detectScript(text: string): Script | null`
- Produces: `export function scriptLanguage(text: string): string | null`
- Produces: `chooseLanguage(previous: string, detected: string | null, defaultCode: string, supportedCodes?: string[], transcript?: string): LanguageDecision`
- Produces: `LanguageDecision = { code: string; accepted: boolean; reason: "detected" | "script" | "unsupported" | "fallback" }`
- Produces: `buildMessages(systemPrompt, history, languageCode, now?, opts?: { detectedCode?: string | null; supportedCodes?: string[] })` — no `reason`.

- [ ] **Step 1: Write the failing language tests**

In `backend/test/voice.language.test.ts`, replace the confidence-based cases with:

```ts
import { chooseLanguage, detectScript, scriptLanguage } from "../src/voice/language.js";

it("trusts a detected language whose script matches the words", () => {
  expect(chooseLanguage("ru", "de", "en", ["de", "ru"], "Welcher Tag ist heute?"))
    .toEqual({ code: "de", accepted: true, reason: "detected" });
});

it("overrides a Latin label on Cyrillic words", () => {
  expect(chooseLanguage("de", "de", "en", [], "Я тебя не расслышал."))
    .toEqual({ code: "ru", accepted: true, reason: "script" });
});

it("does not guess a Latin language from a wrong non-Latin label", () => {
  expect(chooseLanguage("ru", "ru", "en", [], "Quanti anni hai?"))
    .toEqual({ code: "en", accepted: true, reason: "script" });
});

it("overrides a Chinese label when the words contain kana", () => {
  expect(chooseLanguage("en", "zh", "en", [], "何歳ですか。"))
    .toEqual({ code: "ja", accepted: true, reason: "script" });
});

it("trusts ja on Han-only words", () => {
  expect(chooseLanguage("en", "ja", "en", [], "民宿市はどこに位置していますか。"))
    .toEqual({ code: "ja", accepted: true, reason: "detected" });
});

it("falls back to the previous language when no language is detected", () => {
  expect(chooseLanguage("it", null, "en", ["en", "it"], "Buongiorno a tutti"))
    .toEqual({ code: "it", accepted: false, reason: "fallback" });
});

it("replies in English when the detected language is not speakable", () => {
  expect(chooseLanguage("ru", "ka", "en", ["en", "ru"], "შენ ქართული იცი?"))
    .toEqual({ code: "en", accepted: false, reason: "unsupported" });
});

it("keeps English always supported", () => {
  expect(chooseLanguage("ru", "en", "en", ["ru"], "Hello, how are you?"))
    .toEqual({ code: "en", accepted: true, reason: "detected" });
});

it("detects scripts and defaults only where the script is decisive", () => {
  expect(detectScript("Я тебя не расслышал.")).toBe("cyrillic");
  expect(detectScript("何歳ですか。")).toBe("kana");
  expect(detectScript("Dove si trova la città di Minsk?")).toBe("latin");
  expect(scriptLanguage("Я тебя не расслышал.")).toBe("ru");
  expect(scriptLanguage("何歳ですか。")).toBe("ja");
  expect(scriptLanguage("Dove si trova la città di Minsk?")).toBeNull();
  expect(scriptLanguage("民宿市はどこに位置していますか。")).toBe("ja");
});
```

- [ ] **Step 2: Run the language test to verify it fails**

Run: `npx vitest run test/voice.language.test.ts`
Expected: FAIL — `detectScript`/`scriptLanguage` are not exported and `chooseLanguage` still expects confidence.

- [ ] **Step 3: Implement script detection and the new decision**

In `backend/src/voice/language.ts`, add the `Script` type, `SCRIPT_LANGUAGES`, `SCRIPT_DEFAULT`, `detectScript`, and `scriptLanguage` exactly as specified in the Interfaces block. Implement `chooseLanguage` with this algorithm:

1. `const script = detectScript(transcript);`
2. Start with `code = detected ?? (previous || defaultCode)`, `reason = detected ? "detected" : "fallback"`.
3. If `detected` and `script` and `SCRIPT_LANGUAGES[script]` does not include `detected`, set `code` to `SCRIPT_DEFAULT[script]` when that default is allowed by `supportedCodes`, else `previous || defaultCode`; set `reason = "script"`.
4. If `!canSpeakLanguage(code)` or the supported-set check fails, return `{ code: "en", accepted: false, reason: "unsupported" }`.
5. Return `{ code, accepted: reason !== "fallback", reason }`.

Script sets: Latin includes en/es/de/fr/it/pt/nl/pl/tr/af/ca/da/et/fi/gl/no/nn/ro/sv/vi/id/cs/sk/hu/xh/zu; Cyrillic includes ru/uk/sr/bg/mk/be/kk/ky/mn/tg; Greek el; Arabic ar/fa/ur; Hebrew he; Devanagari hi/mr; Thai th; Hangul ko; kana ja; Han zh/ja/yue. Defaults: cyrillic→ru, kana→ja, hangul→ko, greek→el, arabic→ar, hebrew→he, devanagari→hi, thai→th; Latin and Han have no default.

`detectScript` counts letters per script, returns `"kana"` if any kana is present, `"hangul"` if any hangul is present, otherwise the dominant script only when it is at least 60% of letters, else `null`.

- [ ] **Step 4: Run the language test to verify it passes**

Run: `npx vitest run test/voice.language.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing message tests**

In `backend/test/voice.messages.test.ts`, replace the instruction helper and the `unclear` test with:

```ts
const instruction = (target: string, detected: string | null = null) => [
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
```

Update existing expectations: `instruction("Italian")` becomes `instruction("Italian")` with no hint; the detected-code test uses `instruction("Russian", "Italian")`; assert `If that language is unclear, reply in Russian.` instead of `Reply in Russian.`; assert the conciseness sentence is present; delete the `reason: "unclear"` test.

- [ ] **Step 6: Run the message test to verify it fails**

Run: `npx vitest run test/voice.messages.test.ts`
Expected: FAIL — the old `Reply in X.` instruction is still emitted.

- [ ] **Step 7: Implement the new instruction**

In `backend/src/voice/llm/messages.ts`:
- Remove the `reason` option and the `LanguageDecision` import.
- Build the hint from `opts?.detectedCode` only when it is a known `LANGUAGE_NAMES` code; otherwise use the no-hint sentence.
- Emit the eight sentences from Step 5 joined with spaces.
- Keep `cleanPrompt`, the clock, history trimming, and the final position unchanged.

- [ ] **Step 8: Run the message test to verify it passes**

Run: `npx vitest run test/voice.messages.test.ts`
Expected: PASS.

- [ ] **Step 9: Update the bridge call site and its tests**

In `backend/src/voice/byoBridge.ts`:
- `chooseLanguage(currentLanguage, turn.languageCode, greetingLanguage(agent.languageCodes), agent.languageCodes, text)`.
- Remove `repeat` from `reply()` and from `byo llm messages` / `byo language decision` logs; add `script: detectScript(text)` to `byo language decision`.
- Remove the `reason` argument from `reply()` and `buildMessages`.
- Remove the appended `"This is a live phone call. Keep replies short — one or two sentences."`; `buildMessages` owns the conciseness rule.

In `backend/test/voice.byoBridge.test.ts`:
- Replace `Reply in Russian.`/`Reply in German.` expectations with `If that language is unclear, reply in Russian.` / `... German.`.
- Replace the short-low-confidence clarification test with a script-mismatch regression: transcript `"Я тебя не расслышал."`, `language_code: "de"`, `language_confidence: 0.493871` → `byo language decision` has `language: "ru"`, `reason: "script"`, `accepted: true`; the system message contains `If that language is unclear, reply in Russian.`
- Remove `repeat` from all log expectations.
- Update the STT prompt expectations in Step 11.

- [ ] **Step 10: Run the bridge test to verify it passes**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: PASS after the call-site and expectation updates.

- [ ] **Step 11: Update the STT prompt builder and its tests**

In `backend/src/voice/byoBridge.ts`, replace `buildSttPrompt` with an audio description:

```ts
function buildSttPrompt(agent: ByoAgent): string {
  const languages = agent.languageCodes.length
    ? ` The caller may speak: ${agent.languageCodes.join(", ")}.`
    : " The caller may speak any language.";
  const base = `Live phone call with an AI voice agent named ${agent.name}. The agent's opening line: "${agent.greeting.trim()}".`;
  return safeSlice(`${base}${languages}`, STT_PROMPT_MAX_CHARS);
}
```

Update the three prompt assertions in `backend/test/voice.byoBridge.test.ts`:
- `opts.prompt` contains `The caller may speak: en, ru.`
- `opts.prompt` for no languages contains `The caller may speak any language.` and does not contain the system prompt.
- The 1750-char cap still holds.

- [ ] **Step 12: Run all three tests and commit**

Run: `npx vitest run test/voice.language.test.ts test/voice.messages.test.ts test/voice.byoBridge.test.ts`
Expected: PASS.

```bash
git add backend/src/voice/language.ts backend/src/voice/llm/messages.ts backend/src/voice/byoBridge.ts backend/test/voice.language.test.ts backend/test/voice.messages.test.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): trust the caller's words over the STT language label"
```

---

### Task 2: Observability, goodbye coverage, and latency metric

**Files:**
- Modify: `backend/src/voice/byoBridge.ts`
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Produces: `byo tts open` log with `{ callId, provider, modelId, language, voice }`.
- Produces: `byo reply` log with `answer`, `llmModel`, and `eotToFirstTokenMs` instead of `eotToLlmMs`.
- Produces: `GOODBYE` entries for `ja`, `ko`, `zh`, `uk`.

- [ ] **Step 1: Write the failing observability tests**

Add to `backend/test/voice.byoBridge.test.ts`:

```ts
it("logs the TTS session it opens", async () => {
  const ctx = baseDeps();
  await startBridge(ctx);
  expect(ctx.deps.log.info).toHaveBeenCalledWith(
    expect.objectContaining({ callId: "call-1", provider: "assemblyai", language: "en" }),
    "byo tts open",
  );
});

it("logs the spoken answer and the LLM model on reply", async () => {
  const ctx = baseDeps();
  ctx.llmEvents.push({ type: "text", text: "Hello back." }, { type: "done" });
  const bridge = await startBridge(ctx);
  await finishPlayback(ctx, bridge, "greeting");
  const stt = ctx.openStt.mock.results[0].value._ws;
  stt.emit("message", Buffer.from(JSON.stringify({
    type: "Turn", transcript: "hello", end_of_turn: true, turn_order: 1,
  })));
  await vi.waitFor(() => expect(ctx.deps.log.info).toHaveBeenCalledWith(
    expect.objectContaining({ callId: "call-1", turnOrder: 1, answer: "Hello back.", llmModel: "gemini-3.6-flash", eotToFirstTokenMs: 0 }),
    "byo reply",
  ));
});
```

Update the existing `final STT turn` test to expect `eotToFirstTokenMs: 0` and no `eotToLlmMs`.

- [ ] **Step 2: Run the bridge test to verify it fails**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: FAIL — `byo tts open` is not logged, `answer`/`llmModel`/`eotToFirstTokenMs` are absent.

- [ ] **Step 3: Implement the logs and metric**

In `backend/src/voice/byoBridge.ts`:
- After a new TTS session is created in `tryOpen`, log `byo tts open` with `{ callId, provider, modelId, language, voice }`.
- In `reply`, compute `const spokenAnswer = sanitizeForSpeech(answer)` before the `!endingReply` branch; use it for history; log `answer: spokenAnswer` and `llmModel: deps.llm.model`.
- Replace `eotToLlmMs: startedAt - eotAt` with `eotToFirstTokenMs: firstTokenAt ? firstTokenAt - eotAt : null`; keep `llmFirstTokenMs`.
- Add `ja: "さようなら。"`, `ko: "안녕히 가세요."`, `zh: "再见。"`, `uk: "До побачення."` to `GOODBYE`.

- [ ] **Step 4: Run the bridge test to verify it passes**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): log TTS opens, spoken answers, and true EOT latency"
```

---

### Task 3: AssemblyAI batch post-call transcript

**Files:**
- Create: `backend/src/twilio/aaiTranscript.ts`
- Create: `backend/test/twilio.aaiTranscript.test.ts`
- Modify: `backend/src/routes/twilioMedia.routes.ts`
- Modify: `backend/src/routes/agents.routes.ts`
- Modify: `backend/src/twilio/voiceConfigs.ts`
- Modify: `backend/test/voiceConfigs.test.ts`
- Modify: `backend/test/agents.per-account-config.test.ts`

**Interfaces:**
- Produces: `toTranscriptSegments(t: AaiTranscript): { text: string; segments: TranscriptSegment[]; language: string | null }`
- Produces: `transcribeRecording(opts: { apiKey: string; audio: ArrayBuffer; contentType?: string; baseUrl?: string; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; pollMs?: number; maxPolls?: number; onProgress?: (status: string) => void }): Promise<{ text: string; segments: TranscriptSegment[]; language: string | null }>`
- Consumes: `scriptLanguage` from `../voice/language.js`, `TranscriptSegment` from `./voiceConfigs.js`.
- Route behavior: `POST /twilio/recording-callback` downloads the recording with `fetchRecordingMedia`, calls `transcribeRecording`, and stores `transcriptText` + `timelineJson` on the `Call` matched by `twilioRecordingSid`.

- [ ] **Step 1: Write the failing module tests**

Create `backend/test/twilio.aaiTranscript.test.ts`:

```ts
import { describe, expect, it, vi } from "vitest";
import { toTranscriptSegments, transcribeRecording } from "../src/twilio/aaiTranscript.js";

describe("toTranscriptSegments", () => {
  it("maps channel 1 to customer and channel 2 to agent in seconds", () => {
    const out = toTranscriptSegments({
      text: "Hello. Hi.",
      audio_channels: 2,
      utterances: [
        { text: "Hello.", channel: "2", start: 0, end: 1000, confidence: 0.9 },
        { text: "Hi.", channel: "1", start: 1200, end: 2000, confidence: 0.8 },
      ],
    });
    expect(out.text).toBe("Hello. Hi.");
    expect(out.segments).toEqual([
      { speaker: "agent", channel: 2, text: "Hello.", confidence: 0.9, language: null, start: 0, end: 1 },
      { speaker: "customer", channel: 1, text: "Hi.", confidence: 0.8, language: null, start: 1.2, end: 2 },
    ]);
  });

  it("tags script-identifiable languages and leaves Latin null", () => {
    const out = toTranscriptSegments({
      audio_channels: 2,
      utterances: [
        { text: "Я тебя не расслышал.", channel: "1", start: 0, end: 1000 },
        { text: "何歳ですか。", channel: "1", start: 1000, end: 2000 },
        { text: "Dove si trova la città di Minsk?", channel: "1", start: 2000, end: 3000 },
      ],
    });
    expect(out.segments.map((s) => s.language)).toEqual(["ru", "ja", null]);
  });

  it("leaves speakers null when the recording is mono", () => {
    const out = toTranscriptSegments({
      audio_channels: 1,
      utterances: [{ text: "Hello.", channel: "1", start: 0, end: 1000 }],
    });
    expect(out.segments[0].speaker).toBeNull();
  });

  it("falls back to flat text when utterances are missing", () => {
    const out = toTranscriptSegments({ text: "Hello there." });
    expect(out.segments).toEqual([
      { speaker: null, channel: null, text: "Hello there.", confidence: null, language: null, start: null, end: null },
    ]);
  });
});

describe("transcribeRecording", () => {
  it("uploads, submits STT 3.7 multichannel, polls, and maps the result", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, init });
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1", status: "queued" }), { status: 200 });
      return new Response(JSON.stringify({
        id: "t1", status: "completed", text: "Hello.", audio_channels: 2,
        utterances: [{ text: "Hello.", channel: "2", start: 0, end: 1000, confidence: 0.9 }],
      }), { status: 200 });
    });
    const out = await transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), contentType: "audio/mpeg",
      fetch: fetchMock as unknown as typeof fetch, sleep: async () => {},
    });
    expect(out.text).toBe("Hello.");
    expect(out.segments[0].speaker).toBe("agent");
    const submit = calls.find((c) => c.url.endsWith("/v2/transcript") && c.init?.method === "POST");
    const body = JSON.parse(String(submit?.init?.body));
    expect(body.speech_models).toEqual(["assemblyai-stt-3-7"]);
    expect(body.multichannel).toBe(true);
    expect(body.language_detection).toBe(true);
  });

  it("throws on a failed transcript", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1" }), { status: 200 });
      return new Response(JSON.stringify({ status: "error", error: "bad audio" }), { status: 200 });
    });
    await expect(transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), fetch: fetchMock as unknown as typeof fetch, sleep: async () => {},
    })).rejects.toThrow("bad audio");
  });

  it("throws when polling never completes", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1" }), { status: 200 });
      return new Response(JSON.stringify({ status: "processing" }), { status: 200 });
    });
    await expect(transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => {}, maxPolls: 2,
    })).rejects.toThrow("did not finish");
  });
});
```

- [ ] **Step 2: Run the module test to verify it fails**

Run: `npx vitest run test/twilio.aaiTranscript.test.ts`
Expected: FAIL — the module does not exist.

- [ ] **Step 3: Implement `backend/src/twilio/aaiTranscript.ts`**

Implement the exact interfaces from the Interfaces block. Upload with `authorization: apiKey` and `content-type: application/octet-stream`; submit `{ audio_url, speech_models: ["assemblyai-stt-3-7"], multichannel: true, language_detection: true }`; poll `GET /v2/transcript/{id}` after `pollMs` (default 3000) for at most `maxPolls` (default 200); return `toTranscriptSegments` on `completed`; throw the `error` text on `error`; throw `AAI transcript ${id} did not finish after ${maxPolls} polls` on timeout. Use `opts.fetch ?? fetch` and `opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))`.

`toTranscriptSegments` maps `utterance.channel` (string or number) to `speaker` only when `audio_channels >= 2`: 1 → `"customer"`, 2 → `"agent"`, else `null`; converts milliseconds to seconds; uses `scriptLanguage(text)` for `language`; trims text and skips empty; falls back to one flat segment from `t.text` when there are no utterances.

- [ ] **Step 4: Run the module test to verify it passes**

Run: `npx vitest run test/twilio.aaiTranscript.test.ts`
Expected: PASS.

- [ ] **Step 5: Integrate the route and remove Twilio transcription submission**

In `backend/src/routes/twilioMedia.routes.ts`:
- Remove `submitBatchTranscription` from the import.
- In `handleRecordingCallback`, keep the `Call` update with `twilioRecordingSid`; replace the transcription block with:

```ts
if (existing.agentId) {
  void (async () => {
    try {
      const agent = await prisma.agent.findUnique({ where: { id: existing.agentId! } });
      if (!agent?.callTranscript) return;
      const creds = await resolveCredsForCall(existing.id, config);
      if (!creds) return;
      const media = await fetchRecordingMedia(config, creds.accountSid, creds.authToken, recordingSid);
      const result = await transcribeRecording({
        apiKey: config.assemblyAiApiKey,
        audio: media.bytes,
        contentType: media.contentType,
        onProgress: (status) => app.log.info({ callSid, recordingSid, status }, "aai transcript progress"),
      });
      const updated = await prisma.call.updateMany({
        where: { twilioRecordingSid: recordingSid },
        data: { transcriptText: result.text, timelineJson: result.segments as unknown as Prisma.InputJsonValue },
      });
      app.log.info({ callSid, recordingSid, updated: updated.count, chars: result.text.length, language: result.language }, "aai transcript stored");
    } catch (e) {
      app.log.warn({ callSid, recordingSid, err: String(e) }, "aai transcript failed");
    }
  })();
}
```

- In `handleTranscriptCallback`, add `transcriptText: null` to the `updateMany` `where` so a late legacy Twilio transcript cannot overwrite the AAI result; log `updated: 0` as "legacy transcript ignored (row already has a transcript)".
- Import `transcribeRecording` from `../twilio/aaiTranscript.js`.

In `backend/src/routes/agents.routes.ts`:
- Remove `ensureTranscriptionConfig` from the import.
- Remove the two `ensureTranscriptionConfig` provisioning blocks and the `transcriptionConfigId` variables/assignments; keep `ensureRecordingConfig` and the `recordingConfigId` logic.

In `backend/src/twilio/voiceConfigs.ts`:
- Remove `TRANSCRIPTION_CONFIG_NAME`, `ensureTranscriptionConfig`, and `submitBatchTranscription`.
- Keep `extractTranscriptSegments`, `joinTranscriptSentences`, and the status helpers for the legacy webhook.

In `backend/test/voiceConfigs.test.ts`:
- Remove the imports and `describe` blocks for `ensureTranscriptionConfig` and `submitBatchTranscription`; keep the rest.

In `backend/test/agents.per-account-config.test.ts`:
- Remove the `ensureTranscriptionConfig` import, mock entry, and `mockResolvedValue`.
- Replace the two recording-callback transcription tests with one test that mocks `transcribeRecording` and asserts the route stores its result. Add at the top:

```ts
vi.mock("../src/twilio/aaiTranscript.js", () => ({
  transcribeRecording: vi.fn().mockResolvedValue({
    text: "Hello.",
    segments: [{ speaker: "customer", channel: 1, text: "Hello.", confidence: null, language: null, start: 0, end: 1 }],
    language: "en",
  }),
}));
```

Then assert `mockPrisma.call.updateMany` was called with `data: expect.objectContaining({ transcriptText: "Hello." })` after the callback. The `fetch` mock must return audio bytes for `fetchRecordingMedia` (`new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } })`).

- [ ] **Step 6: Run the route and config tests**

Run: `npx vitest run test/twilio.aaiTranscript.test.ts test/voiceConfigs.test.ts test/agents.per-account-config.test.ts test/twilio.webhooks.routes.test.ts`
Expected: PASS. If the legacy webhook test expects an unconditional update, update it to the new `transcriptText: null` guard.

- [ ] **Step 7: Commit**

```bash
git add backend/src/twilio/aaiTranscript.ts backend/src/routes/twilioMedia.routes.ts backend/src/routes/agents.routes.ts backend/src/twilio/voiceConfigs.ts backend/test/twilio.aaiTranscript.test.ts backend/test/voiceConfigs.test.ts backend/test/agents.per-account-config.test.ts backend/test/twilio.webhooks.routes.test.ts
git commit -m "feat(transcripts): use AssemblyAI batch STT 3.7 for post-call transcripts"
```

---

### Task 4: Documentation, full verification, and push

**Files:**
- Modify: `docs/voice-runtime.md`

- [ ] **Step 1: Update the runtime documentation**

In `docs/voice-runtime.md`:
- STT prompt: replace "built from the system prompt capped at 1750 chars" with "a natural-language description of the call (agent name, opening line, expected languages) capped at 1750 chars; it is not the agent's instruction prompt."
- Language selection: replace the confidence-threshold and `repeat` rules with the script-aware policy: the transcript text is authoritative; `detectScript`/`SCRIPT_LANGUAGES` override a label whose script contradicts the words; `language_confidence` is logged but never gates a turn; reasons are `detected`, `script`, `unsupported`, `fallback`.
- LLM instruction: the detected language is an explicit hint that may be wrong; the model replies in the caller's actual language and uses the selected language only when the words are unclear; the conciseness rule is a prompt rule, not a token cap.
- Post-call transcript: new section describing AssemblyAI batch STT 3.7 multichannel, channel 1 = customer / channel 2 = agent, `timelineJson` segments, and the legacy Twilio webhook only filling empty rows.
- Observability: `byo tts open`, `byo reply` `answer`/`llmModel`/`eotToFirstTokenMs`; `byo language decision` `script` and no `repeat`.

- [ ] **Step 2: Run the full backend verification**

Run in `backend/`:
- `npm test`
- `npx tsc --noEmit --skipLibCheck`
- `npm run build`

Expected: all tests pass, TypeScript reports no errors, build succeeds.

- [ ] **Step 3: Review the diff**

Run: `git diff --stat` and `git diff` — confirm only the planned files changed, no secrets, no unrelated edits.

- [ ] **Step 4: Commit and push**

```bash
git add docs/voice-runtime.md
git commit -m "docs(voice): document script-aware language policy and AAI post-call transcripts"
git push origin main
```

- [ ] **Step 5: Remove the unused Railway `VOICE_ENGINE` variable**

Run: `railway variables --service backend --environment "callmax env" --unset VOICE_ENGINE`
Expected: the variable is removed; the service redeploys or picks it up on the next deploy. The code never reads it.
