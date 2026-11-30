# TTS Pipeline Separation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make TTS pipelines fully independent (own settings/state/fallback/verify/voices/folders); changing or adding one never affects another; keep `assemblyai-stt-3-7-realtime-agent -> AssemblyAI LLM Gateway` shared; only TTS differs.

**Architecture:** Keep shared STT (`voice/stt/aaiStt.ts`) + LLM (`voice/llm/*`) + one orchestration (`byoBridge`: barge-in, marks, splitter, history). Restructure `voice/tts` into `tts/pipelines/<name>/` (adapter, capabilities, params, verify) + `tts/shared/` + `tts/registry.ts`. `provider` selects the adapter; `TtsConfig.id` identifies a settings instance. Per-agent voice is a map `Agent.ttsVoices` keyed by pipeline (`TtsConfig.id` or `"default"`), so each pipeline keeps its own voice when the agent switches. Remove implicit cross-provider fallback; keep insurance via `allowCrossProviderFallback=false` + optional `fallbackPipelineId`. Per-pipeline `failedProviders`, `ttsSessions`, `verify`, `params`. `agent.languageCodes` stays a SHARED supported-reply set (also used by STT + LLM); language handling is an adapter capability (`languageMode: pinned | auto | param`). Pipelines: `assemblyai-tts-1`, `gemini-tts`; honest stubs `grok-tts`, `cartesia-tts` (no seeds, no UI until real).

**Tech Stack:** TypeScript, Fastify, Prisma, Vitest; existing `assemblyai-tts-1` WebSocket + Gemini Enterprise `generateContent`; `google-auth-library`.

**Owner-confirmed decisions (2026-11-30):**
- Shared: STT 3.7 + LLM Gateway + one orchestration (`byoBridge`). Only TTS differs.
- Each pipeline's settings live in its own folder: `tts/pipelines/<name>/` (adapter, capabilities, params, verify); shared code in `tts/shared/`.
- Per-agent voice is stored per pipeline (`Agent.ttsVoices` map, key = `TtsConfig.id` or `"default"`), so switching pipelines never loses the other pipeline's voice. Voice is a tenant choice, not platform config: it does NOT move to `TtsConfig`.
- Grok and Cartesia are added now as honest stubs (folder + adapter shape + throw), no seed rows and no UI until the real API is implemented; later only the adapter body/params change.
- Language handling is part of the adapter contract (`languageMode: pinned | auto | param`): AAI pins the language per WS session, Gemini auto-detects from text, future providers declare their own mode.
- STT language detection (`detectedLanguage`/`languageConfidence`) is shared and out of scope; monitoring only.

**Spec:** inline (user accepted recommendations in session); reference current `docs/voice-runtime.md` + `backend/src/voice/tts/*` + `backend/src/voice/catalog.ts`.

## Global Constraints
- Shared always: `assemblyai-stt-3-7-realtime-agent`, `AssemblyAI LLM Gateway` (`aaiLlmGatewayBaseUrl` default `https://llm-gateway.assemblyai.com/v1`), `voice/stt`, `voice/llm`, `END_CALL_TOOL`, `fallbackModelIds`/`circuitBreaker`, `byoBridge` orchestration. Only TTS differs.
- Pipeline 1 `assemblyai-stt-3-7-realtime-agent -> AssemblyAI LLM Gateway -> assemblyai-tts-1`.
- Pipeline 2 `assemblyai-stt-3-7-realtime-agent -> AssemblyAI LLM Gateway -> custom TTS`, now `gemini-3.8-flash-tts`, extensible `grok`/`cartesia`/others `"custom tts"`.
- `TtsProvider = "assemblyai" | "gemini" | "grok" | "cartesia"`; `provider` selects the adapter; `PipelineId = TtsConfig.id` identifies the instance.
- Output μ-law 8 kHz mono to Twilio; no transcoding. Gemini `responseFormat=AUDIO_MULAW`; AAI μ-law; Twilio 20ms→100ms.
- `assemblyai-tts-1` `AAI_TTS_LANGUAGES`=`en,es,de,fr,it,pt`; per-adapter `ttsLanguageFor`; per-adapter `ttsVoiceFor`; `AAI_VOICES` vs `GEMINI_VOICES` vs stub voices. `agent.voice` is gone; `Agent.ttsVoices[pipelineId]` wins, `null`/absent = Auto. Gemini 132 langs (`gemini-3.8-flash-tts`); `AUDIO_MULAW`.
- `agent.languageCodes` shared supported-reply set (+STT hint + LLM); per-pipeline TTS capability computed separately. NOT duplicated per pipeline unless explicit `TtsConfig.params.languageCodes` override added.
- Per-pipeline `voice`, keys, params, `failedProviders`, `ttsSessions`, `verify`. `TtsConfig.params Json` holds provider-specific extras (`location`, `audioFormat`, `sampleRate`, `style`, endpoints) — no per-provider columns. No shared mutable TTS state across pipelines.
- `allowCrossProviderFallback=false` default; `failedProviders` per-pipeline; `TTS runtime error` non-fatal + retry-within-pipeline; optional `fallbackPipelineId`.
- `GEMINI_PLATFORM_API` (Gemini Enterprise SA JSON; `cloud-platform`; `global`) separate from `ASSEMBLYAI_API_KEY`,`aaiTtsHost`.
- `TtsConfig` backward compatible; seeds only `tts_default_aai`,`tts_platform_gemini`; no grok/cartesia rows until real adapters exist.
- Stubs: `grok-tts`, `cartesia-tts` implement the adapter contract, declare capabilities (`implemented:false`), and throw an honest "not implemented" on open; never fake audio.
- Don't touch `docs/superpowers/plans/*` archived. TDD; commit per task; 406 tests green baseline.

## Review Focus
- A change to `assemblyai-tts-1` settings must not alter `gemini-tts` output/routing; and vice versa (`isolation` test).
- `provider` -> adapter registry: unknown provider must not silently become `assemblyai` or `gemini` (only `allowCrossProviderFallback`/`fallbackPipelineId`).
- `Agent.ttsVoices` isolation: switching pipeline keeps each pipeline's voice; voice is validated against that pipeline's adapter, not the previous one.
- `canSpeakLanguage`/`languageMode`: AAI 6 vs Gemini 132 vs future; unsupported -> within-pipeline policy, not cross.
- `agent.languageCodes` shared change affects BOTH pipelines (it's STT+LLM supported-set) — distinguish from per-pipeline voice.
- Cross-fallback off must not make TTS mute; `TTS runtime error` non-fatal + retry; explicit `fallbackPipelineId`.
- Answer language vs route language: shared derivation feeds the adapter per `languageMode`; must not break pipeline isolation.
- Backward compat: existing `TtsConfig(provider+modelId)` + `Agent.ttsConfigId`/`voice` still work; migration maps `voice` into `ttsVoices["<ttsConfigId ?? default>"]`.
- Stubs return honest error; not fake audio; not listed in UI until real.

---

### Task 0: Freeze contract + baseline

**Files:** Create `backend/src/voice/tts/shared/contract.ts`; snapshot `docs/...`. Test: `backend/test/voice.ttsContract.test.ts`.

**Interfaces:** `TtsProvider`,`PipelineId`,`TtsAdapter`,`TtsCapabilities`,`LanguageMode`,`TtsSession`,`TtsOpenOpts`,`TtsProviderParams`,`TtsVoices` (map `pipelineId -> voice`).

- [ ] Write failing test asserting adapter/capabilities shape + `TtsProvider` extended + `PipelineId` + `implemented`.
- [ ] `npx tsc --noEmit` + `npm test` baseline (42/406) green.

### Task 1: Schema — `TtsConfig.params` + per-agent per-pipeline voice + migration

**Files:** `backend/prisma/schema.prisma`, new migration; seeds. Test `ttsConfigs.routes`.

- [ ] `TtsConfig`: add nullable `params Json`, `allowCrossProviderFallback Boolean @default(false)`, `fallbackPipelineId String?`. Keep `provider`,`modelId`,`type`; no per-provider columns (`location`/`audioFormat`/`sampleRate`/`style` go into `params`).
- [ ] `Agent`: add `ttsVoices Json @default("{}")` — map `TtsConfig.id | "default" -> voice`; migration backfills the map from the old `voice` + `ttsConfigId`. KEEP the old `voice` column as legacy until Task 8 switches every usage, then drop it (keeps each task green).
- [ ] Seeds stay `tts_default_aai`,`tts_platform_gemini` only; no grok/cartesia rows until real adapters exist. Verify `GET /api/tts-configs`.

### Task 2: Folder structure per pipeline

**Files:** `tts/pipelines/assemblyai-tts-1/*`,`tts/pipelines/gemini-tts/*`,`tts/pipelines/grok-tts/*`,`tts/pipelines/cartesia-tts/*`,`tts/shared/*`,`tts/registry.ts`,`tts/router.ts`,`tts/verify.ts`.

- [ ] Move `aaiTts.ts`→`assemblyai-tts-1`, `geminiTts.ts`→`gemini-tts`; each folder exports its adapter + capabilities + params + verify.
- [ ] `grok-tts` / `cartesia-tts` stubs: full adapter shape, `implemented:false`, placeholder param types with `TODO` (endpoint, auth, audio format, voice), `open` throws `"<Provider> TTS is not implemented"`. No seed rows, no UI.
- [ ] `tsc` + existing `aaiTts`/`geminiTts` tests pass.

### Task 3: `TtsProvider` + registry + catalog

**Files:** `voice/catalog.ts`,`voice/llm/resolve.ts`,`tts/registry.ts`,`ttsConfigs.routes.ts`,`frontend/lib/api.ts`,`Agents.tsx`.

- [ ] `TtsProvider+="grok"|"cartesia"`; `TTS_MODELS` entries (empty for stubs); `getVoices`/`normalizeVoice`/`isValidVoice`/`defaultVoice` handle stubs (empty voices, no default).
- [ ] `providerFor`: explicit mapping; unknown -> reject, not `assemblyai`; `null` -> `assemblyai` default. `isTtsProvider` includes stubs.
- [ ] `/api/tts-configs/voices` includes all providers; frontend types. Verify `tsc`,`agents`,`ttsConfigs`.

### Task 4: Isolate `ttsCandidates` (remove implicit cross-provider fallback)

**Files:** `voice/tts/router.ts`,`voice/byoBridge.ts`,`agents.routes.ts`.

- [ ] `ttsCandidates` -> selected adapter only; remove `geminiAvailable`,`excludedProviders`,`last-resort aai(en)`,`aaiLanguageWarnings` cross; `publish` probe selected only. `allowCrossProviderFallback` default false + `fallbackPipelineId`.
- [ ] Per-pipeline `failedProviders`,`ttsSessions` key `pipelineId:`; `MAX_TTS_SESSIONS` per pipeline. Voice resolved from `Agent.ttsVoices[pipelineId]`. **isolation test.** `voice.ttsRouter` rewritten.

### Task 5: Adapter language capabilities + per-pipeline voice

**Files:** `voice/tts/pipelines/*`,`voice/language.ts`,`byoBridge`,`agents.routes`.

- [ ] Each adapter declares `languageMode` (`pinned` AAI, `auto` Gemini, future `param`), `canSpeak(code)`, `voices`, `defaultVoice(code)`.
- [ ] `chooseLanguage(..., adapter)`; `ttsLanguageFor(adapter, code)`; `ttsVoiceFor(adapter, agentVoice, code)`; `Agent.ttsVoices[pipelineId]` is the voice source. `agent.languageCodes` shared.
- [ ] Tests: AAI pinned vs Gemini auto vs stub; switching pipeline keeps both voices.

### Task 6: Per-adapter `verifyTtsAccess` (no cross)

**Files:** `tts/pipelines/*/verify.ts`,`voice/tts/verify.ts`,`agents.routes.ts`.

- [ ] Verify selected adapter only, with its params/keys; stubs fail honestly (`implemented:false`). `voice.ttsVerify`.

### Task 7: Per-pipeline params + keys

**Files:** `tts/pipelines/*`,`voice/catalog.ts`,`config.ts`.

- [ ] AAI: `voice`+`language`+6; Gemini: `voiceConfig`+`languageCode`+`speechMetadata`+`responseModalities`+`AUDIO_MULAW`+`location`+`model`+`GEMINI_PLATFORM_API`; read from `TtsConfig.params` with defaults; each adapter validates its own params.
- [ ] Stubs define placeholder `params` types (`endpoint`,`auth`,`audioFormat`,`voice`) with `TODO` so the body is the only later change. `tsc`,tests.

### Task 8: Wiring `agents.routes` + `twilioMedia` + frontend

**Files:** `agents.routes.ts`,`twilioMedia.routes.ts`,`frontend`.

- [ ] `ttsConfigId` -> selected pipeline; `ttsVoices` map read/write; `voice` validated against the selected adapter; `publish` probes selected only; snapshot includes pipeline id + voice. After all usages switch, add the migration that drops the legacy `Agent.voice` column.
- [ ] `twilioMedia`: pass provider, modelId, params, resolved voice. Frontend: pipeline dropdown, per-pipeline voice list, unsupported-language warnings; stubs hidden (no config rows). `tsc`,`agents`,`twilioMedia`,`ttsConfigs`,frontend.

### Task 9: Shared answer-language derivation -> adapter `languageMode`

**Files:** `voice/language.ts`,`byoBridge.ts`,`tts/pipelines/*`.

- [ ] After the first LLM sentence (not the full answer), derive the actual answer language (script detection; ambiguous Latin -> keep route). Adapter consumes: `pinned` -> reopen/select session language on mismatch; `auto` -> log only; `param` -> pass.
- [ ] Log `routeLanguage`, `answerLanguage`, `ttsLanguage` separately. Tests; no cross-pipeline effects.

### Task 10: docs + session-memory

- [ ] `docs/voice-runtime`,`README`,`FAQ`,`.env.example`,`prisma`,`.opencode/session-memory`.

---

## Self-review
- Coverage: isolation+shared-STT/LLM+extensible provider+grok/cartesia stubs+per-pipeline voice+cross-fallback+language capabilities+verify+params+frontend+docs.
- Proportion: phased, not code dump.
- Not building until approved.
