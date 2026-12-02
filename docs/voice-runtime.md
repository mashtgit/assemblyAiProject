# Voice runtime — implemented behavior

> **Single source of truth for voice.** The historical plans were removed from the repository; their full text remains in git history (`git log --all -- docs/superpowers/plans/`). Read this file first — it is the only current runtime reference.
> **Status (2026-12-02):** the two production voice pipelines are stable and verified in live PSTN calls. No open owner gates, no pending fixes. Both pipelines use the same STT and LLM layers; they differ only in the final TTS stage.
> **Scope:** BYO cascade only — the AssemblyAI Voice Agent API and the legacy engine are removed. Rollback = `git revert` + redeploy; DB rollback = restore a pre-migration backup before redeploying reverted code. Migration `20261125_drop_legacy_voice` is already applied in production.

## The two pipelines

Both pipelines share `assemblyai-stt-3-7-realtime-agent` (STT) and AssemblyAI's LLM Gateway (default `gemini-3.6-flash`, plus optional custom OpenAI-compatible LLM and up to two Gateway fallback models). Selection is per agent via the **Voice pipeline** field (`Agent.ttsConfigId`; `null` = the built-in default).

| | Pipeline 1 — Default | Pipeline 2 — Custom TTS (CallMax) |
|---|---|---|
| UI option | `Default (AssemblyAI TTS-1)` | `Gemini TTS (CallMax)` (`tts_platform_gemini`) |
| TTS | `assemblyai-tts-1` | `gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts` |
| Provider | AssemblyAI | Gemini Enterprise Agent Platform (Vertex AI) |
| Languages | en/es/de/fr/it/pt only | any language (132), inferred from the reply text |
| Language mode | `pinned`: one session per language, opened at connect time | `auto`: no language parameter; text + voice only |
| Credential | `ASSEMBLYAI_API_KEY` | `GEMINI_PLATFORM_API` (service-account JSON) |

The **custom TTS layer is provider-agnostic by design**: `TtsConfig` rows are seed-only platform configuration (`id`, `type`, `name`, `provider`, `modelId`, `params`, `allowCrossProviderFallback`, `fallbackPipelineId`). Grok and Cartesia stubs already exist in the adapter registry but are not selectable in the dashboard. Adding another custom TTS provider means adding an adapter + a seeded `TtsConfig` row + voices; STT/LLM/bridge logic does not change.

## Engine selection and Activate

- BYO is the only call path; there is no engine flag and no remote voice-agent bridge.
- Editing an active agent returns it to `draft`; `PUT status=active` is rejected.
- `POST /api/agents/:id/publish` (Activate) validates languages, keyterms, TTS provider/model/voice and required keys, probes the primary LLM plus every configured fallback on the Gateway, probes TTS with the actual voice/language the runtime would open, then saves a key-free snapshot and sets `status=active`.
- Activate never creates or updates a remote voice agent.
- Migration `20261122_add_agent_fallback_models` added `fallbackModelIds` / `circuitBreaker` and is applied.

## BYO call path

1. Signed Twilio `POST /twilio/voice` resolves the tenant, creates/reuses the `Call`, returns `<Connect><Stream>` with `callId`, `agentId` and an expiring HMAC token.
2. `/media-stream` accepts `start` only when the token matches call+agent; pre-start frames are bounded.
3. Twilio 20 ms μ-law/8 kHz frames are grouped into 100 ms (800-byte) binary chunks for STT.
4. STT: `assemblyai-stt-3-7-realtime-agent`, `mode=balanced`, `language_detection=true`, `previous_context_n_turns=1`, optional `language_codes` (sent only when `Agent.languageCodes` is non-empty), `keyterms_prompt` (non-empty keyterms), `agent_context`, and a contextual `prompt` capped at 1750 chars. Updates use `UpdateConfiguration`.
5. Each final STT turn streams an OpenAI-compatible chat completion; SSE text and tool-call fragments are accumulated safely.
6. Complete sentences go to the selected TTS pipeline; base64 μ-law/8 kHz audio goes straight to Twilio — no transcoding.
7. A Twilio `mark` confirms real playback; only then is assistant text committed to history and sent back to STT as `agent_context`.

## Language behavior

- STT reports `language_code` + `language_confidence`; confidence is logged, never a veto. A wrong label with contradictory script is corrected via `detectScript` (`SCRIPT_DEFAULT`: cyrillic→ru, kana→ja, hangul→ko, greek→el, arabic→ar, …; Latin/Han are ambiguous and fall back to `en`).
- `Agent.languageCodes` is the shared supported set for caller languages/replies; empty means native code-switching. It is also the optional STT steering list when non-empty.
- The greeting uses `greetingLanguage(languageCodes)` (single configured language, else `en`).
- Every final turn logs `byo language decision` with `transcript`, `detectedLanguage`, `languageConfidence`, `script`, `accepted`, `reason`, `language`.

### Pipeline 1 (pinned AAI TTS-1)

- The system prompt constrains the **model output** to en/es/de/fr/it/pt and asks for a leading language tag (`[en]`, `[es]`, `[de]`, `[fr]`, `[it]`, `[pt]`) describing the language of the reply. A caller language outside the six gets an English reply.
- The bridge buffers the first streamed tokens, strips the tag before speech/history, validates it with `adapter.canSpeak`, and reopens the pinned session on that language **before the first sentence is spoken**. No valid/inferred tag → existing script-based `answerLanguage`/`ttsLanguageFor` fallback.
- A decisive non-Latin script in the model's text (e.g. Russian written despite the contract) is never sent to the pinned English voice: one short English fallback phrase ("Sorry, I don't have a voice for that language yet — I can continue in English.") is spoken once and the rest of that answer is dropped. Latin-script languages cannot be distinguished by `detectScript`; the tag contract is the guard there.
- Russian/Arabic and other unsupported caller languages therefore produce a **clean English answer**, not synthesized garbage.
- Greeting and `end_call` goodbye still use the route language and do not pass through the tag guard; keep `languageCodes` empty unless the configured greeting/goodbye language is speakable by AAI TTS-1.

### Pipeline 2 (custom Gemini TTS)

- Gemini has no language parameter; it speaks whatever language the LLM wrote. `ttsLanguage` in the logs is bookkeeping, not a guarantee.
- No leading tag and no pinned-session reopen: the bridge only logs the language decision. The model follows the ordinary system prompt and may reply in any language.

### LLM prompt and history

- `buildMessages` emits one authoritative instruction block after the UTC clock: STT hint (may be wrong), reply-language rule, supported set, unclear/garbled → ask to repeat, concision, and the pipeline-1 tag contract when applicable. User-supplied duplicate language directives are stripped from the agent prompt.
- History is capped at 30 messages / 8000 chars. An interrupted answer is marked `(answer interrupted)` in history only — never spoken.

## TTS routing and failures

- Each pipeline is isolated: `TtsConfig.params`, per-pipeline voice (`Agent.ttsVoices[id]`), keys and sessions are keyed by pipeline id. `ttsCandidates` contains the selected pipeline only unless `allowCrossProviderFallback=true` **and** `fallbackPipelineId` is set; there is no implicit cross-provider fallback.
- At most three TTS sessions per call (`MAX_TTS_SESSIONS`); Gemini sessions are keyed by provider, AAI sessions by provider+language.
- Gemini Enterprise: `aiplatform.googleapis.com`, `publishers/google/models/{model}:generateContent|:streamGenerateContent?alt=sse`, location `global`/`us`/`eu`, OAuth2 service account (`cloud-platform`, `roles/aiplatform.user`), `responseModalities=["AUDIO"]`, `AUDIO_MULAW` 8 kHz mono. `interactions` and `generativelanguage` are not Vertex; a bare API key is legacy-only.
- Runtime/open-time TTS errors are logged with their cause, the failing provider is excluded from subsequent candidates, and the call is not torn down. With no explicit fallback configured the affected turn is skipped (`byo reply skipped`, `tts-unavailable`); the call stays alive.

## Gateway fallback models

- `fallbackModelIds` (max 2, curated Gateway whitelist, different from primary) and `circuitBreaker` are Gateway-only. Requests add `fallbacks: [{ model }, ...]` when non-empty; breaker thresholds `percent_threshold: 200`, `failure_threshold: 20`.

## Interruption and termination

- `SpeechStarted` during LLM/TTS aborts the LLM, clears Twilio audio, cancels TTS and invalidates pending marks; unheard text is not committed to history.
- `end_call` speaks its optional message or a localized goodbye, waits for playback mark, then hangs up. Streaming sessions are explicitly terminated on teardown.

## Security boundaries

- Twilio webhook signatures are verified; `TWILIO_SKIP_SIGNATURE=1` works only outside production.
- Media WebSockets require a signed call token, authenticate within five seconds, bound pre-start frames, disable compression and cap messages at 64 KiB.
- Custom LLM URLs must be public HTTPS with no embedded credentials; private/special IPs and redirects are rejected.
- Keys stay server-side and never appear in snapshots, API responses or logs. `GEMINI_PLATFORM_API` holds a single-line service-account JSON (not `GCP_CREDENTIALS`, not an API key); OAuth tokens are minted in memory.

## Runtime variables

- Required: `ASSEMBLYAI_API_KEY`.
- Required only for pipeline 2: `GEMINI_PLATFORM_API` (service-account JSON; legacy bare API key still accepted on the non-Vertex path).
- Optional: `AAI_STREAMING_HOST`, `AAI_TTS_HOST`, `AAI_LLM_GATEWAY_URL`, `AAI_STT_MODE`, `AAI_VOICE_FOCUS`.

## Verification boundary

- Automated gate at `d092d6e` (2026-12-02): backend **479 tests**, `tsc --noEmit` clean, `tsc -p` build green; frontend `tsc -b`, `vite build` and 20 tests green. Graphify updated after the code changes.
- Both pipelines were verified in live calls on 2026-12-02 via authenticated Railway CLI logs:
  - Pipeline 2 (`ttsProvider="gemini"`, `tts_platform_gemini`): RU/IT/DE/ES replies and correct date/goodbye; no TTS errors.
  - Pipeline 1 (`ttsProvider="assemblyai"`, `pipelineId="default"`): RU→EN (no garbage), IT/ES replies, language tag used to open the correct pinned session (`answerLanguage === ttsLanguage`), no `tts-mismatch-fallback`, `bargeIns=0`, `toolCalls=1` only on explicit goodbye, `eotToFirstMediaMs` ≈1.1–1.8 s.
- Real-time `byo` logs are authoritative for what the agent said; the dashboard transcript is a **post-call batch re-transcription of the Twilio recording** and may mishear names, dates and rapid speech.
- Known residual limitations (not open fixes): STT can mislabel short phrases with high confidence; `detectScript` cannot distinguish Latin-script languages; the greeting/goodbye path bypasses the pipeline-1 tag guard; dashboard shows a static supported-language notice (en/es/de/fr/it/pt) for pipeline 1.
