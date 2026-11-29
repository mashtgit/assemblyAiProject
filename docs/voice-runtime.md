# Voice runtime — implemented behavior

> **Single source of truth for voice.** Closed plans in `docs/superpowers/plans/` are short archive stubs; full historical text is in git (`git show d6f3e59:<path>`). Read this file first — you do not need the plans for current behavior.
> **Status:** BYO-only cutover deployed and verified 2026-11-25 (`d6f3e59`). Language-policy and call-observability fixes deployed 2026-11-27 (`3d3dbb6`, `e1bdd03`; Railway + Cloudflare Pages auto-deploy). Voice plans 18/22/25.11 and the three 27.11 plans are closed. Owner-gated: EN → RU → EN → IT control sequence and a post-deploy verification call.
> **Scope:** BYO cascade only — the AssemblyAI Voice Agent API and the legacy engine are removed. Code rollback = `git revert` + redeploy; DB rollback = restore a pre-migration backup (columns + data) before redeploying reverted code. Migration `20261125_drop_legacy_voice` is already applied in production (08:24 UTC 25.11).

## Engine selection and Activate

- BYO is the only call path: Twilio Media Streams → AssemblyAI STT 3.7 → Gateway/custom LLM → AssemblyAI TTS-1 or Gemini TTS. There is no engine flag and no remote voice-agent bridge.
- Rollback is a code rollback — `git revert` + redeploy — not a runtime switch. Migration `20261125_drop_legacy_voice` drops `Agent.assemblyAgentId` and `Agent.voiceEngine`; reverting code alone does not restore those columns or their remote-ID data. DB rollback requires restoring a pre-migration backup (columns + data) before redeploying the reverted code, so take that backup before applying the migration.
- Editing an active agent changes it to `draft`. `PUT status=active` is rejected.
- `POST /api/agents/:id/publish` (the **Activate** button) revalidates languages, keyterms, TTS provider/model/voice, and required runtime keys, then probes **both** the LLM and TTS before activation:
  - LLM: probes the primary model **and every configured fallback model** on the Gateway, so a fallback the account cannot use fails at publish instead of going mute mid-call.
  - TTS: probes the configured provider with the actual voice/language the runtime would open (provider, model, voice and language matched to the runtime), so a rejected provider fails loudly at publish instead of hanging up on the first call.
  - It then saves a key-free local snapshot and sets `status=active`.
- Activate never creates or updates a remote voice agent; it validates and probes locally, then saves the key-free snapshot and sets `status=active`.
- Migration `20261122_add_agent_fallback_models` adds the `fallbackModelIds` / `circuitBreaker` columns and **must be applied on Railway** before the fallback-model feature is active.

## BYO call path

1. Signed Twilio `POST /twilio/voice` resolves the tenant from the called number, creates/reuses the `Call`, and returns `<Connect><Stream>`.
2. TwiML includes `callId`, `agentId`, and an expiring HMAC token as nested `<Parameter>` values. `/media-stream` accepts `start` only when the token matches call+agent.
3. Twilio's 20 ms μ-law/8 kHz frames are grouped into 100 ms (800-byte) binary chunks for AssemblyAI streaming STT.
4. STT uses `assemblyai-stt-3-7-realtime-agent`, `mode=balanced` by default, language detection, keyterms/Voice Focus, and `agent_context`. No `language_codes` steering is sent: `Agent.languageCodes` is the supported reply set, at most a soft hint in the STT prompt, not a detection constraint.
   - `Turn.language_confidence` is propagated onto `SttTurn`. `keyterms_prompt` is sent when `keyterms` is non-empty (≤100 terms, ≤50 chars each), and a contextual `prompt` built from the system prompt capped at **1750 chars**. Updates flow through `UpdateConfiguration`.
5. Each final STT turn calls an OpenAI-compatible streaming chat endpoint. AssemblyAI Gateway uses a raw API key; custom providers use `Bearer`. SSE text/tool-call fragments are accumulated safely.
6. Complete sentence chunks go to TTS and return raw base64 μ-law/8 kHz audio directly to Twilio—no transcoding.
7. A Twilio `mark` confirms real playback. Only then is assistant text committed to history and sent back to STT as `agent_context`.

### Language selection (per turn)

- STT detects **any** caller language — there is no language steering, and a high confidence score never blocks a supported language.
- The agent replies in the detected language when it is speakable and in the supported set.
- An unsupported caller language (or one TTS cannot speak) gets an **English reply**.
- When the meaning is unclear — low detection confidence (below 0.30 at any length, or below 0.35 for a short transcript) — the agent asks the caller to repeat instead of guessing. Confidence only marks the turn `unclear`; it never vetoes a supported language.
- `Agent.languageCodes` is the **supported reply-language set**, not STT steering: empty means all speakable languages, and `en` is always allowed. The LLM receives the detected language as a hint plus the supported set and these rules in the system prompt, so the reply follows the caller's last request within the set.
- Before the caller speaks, the language is `greetingLanguage(languageCodes)`: the single configured language if exactly one is set, otherwise `en`. This greeting default is also the fallback passed to `chooseLanguage` when STT reports no language.
- Every final turn logs a `byo language decision` event with `turnOrder`, raw caller `transcript`, `detectedLanguage`, `languageConfidence`, `accepted`, `repeat`, `reason` (`detected` / `unsupported` / `unclear` / `fallback`), and the resulting `language`.

### LLM reply language and history

- There is **one authoritative language instruction**, emitted once by `buildMessages` in the system prompt: the detected language is a hint, the turn decision supplies the target language, the supported reply set is listed, and the four rules are spelled out (follow the caller within the set, English outside it, ask to repeat when unclear, never claim to speak only one language). The language is not duplicated into individual history messages.
- Conversation history is capped at **30 messages / 8000 characters** (most recent kept, char-safe slicing).
- When a reply is interrupted, only a short `(answer interrupted)` assistant marker is kept in history (so the LLM never sees two consecutive user turns); the marker is never sent to TTS or spoken.

## TTS routing

- AssemblyAI TTS-1: en/es/de/fr/it/pt, one lazy WebSocket session per language. The bridge caches at most three TTS sessions total per call; Gemini uses one shared HTTP queue.
- Gemini (`gemini-3.8-flash-tts` / `gemini-3.8-flash-lite-tts`): **Gemini Enterprise Agent Platform (Vertex AI)**, `POST https://aiplatform.googleapis.com/v1/projects/{project}/locations/{global|us|eu}/publishers/google/models/{model}:streamGenerateContent?alt=sse` (or `:generateContent`). **`generateContent` + `streamGenerateContent` supported; `interactions` NOT supported.** Auth **OAuth2 service account, no API key**. `generationConfig.responseModalities=["AUDIO"]`, `speechConfig.voiceConfig.voice`, **`responseFormat=[{audio:{mimeType:AUDIO_MULAW}}]` → G.711 μ-law 8 kHz mono** (`sampleRate` ignored; `temperature/topP/topK/systemInstruction` rejected); audio in `candidates[].content.parts[].inlineData.data` (base64 μ-law → Twilio, no transcoding); one serialized HTTP request per sentence so audio order cannot interleave. OAuth via `google-auth-library` (`cloud-platform`); `@google-cloud/vertexai` not used. A **legacy Gemini API (`generativelanguage`) + `x-goog-api-key` + `interactions`** path is kept for backward compatibility only; it is not Vertex, service accounts are rejected there, and `gemini-3.8-flash-tts` does not support `interactions`.
- Gemini TTS is verified in live calls (`ttsProvider:gemini` in `byo first media`) and against live GCP (`audio/mulaw; rate=8000; channels=1`). The `ttsLanguage` value in that log is bookkeeping only: the Gemini request carries text + voice and no explicit language field, so Gemini infers the reply language from the text.
- AAI configured + supported language → AAI first; Gemini is an open-time fallback when its platform key exists.
- AAI configured + unsupported language → Gemini when available; otherwise English AAI with a warning.
- Gemini configured + supported AAI language → Gemini first, AAI open-time fallback.
- A **runtime** TTS error is **non-fatal**: the failing provider is added to `failedProviders` (its sessions closed and excluded from subsequent routing), routing retries the remaining cross-provider candidates, and the last resort is English AAI with a warning — the call is not torn down. The error cause is recorded in the `TTS runtime error: ...` log message (open-time failures are logged as `TTS open failed; trying fallback`). Failures at open time fall through the candidate list the same way.

## Gateway fallback models

- Agent config carries `fallbackModelIds` (**max 2**, each on the curated Gateway whitelist and **different from the primary model**) and a `circuitBreaker` flag. Both are Gateway-only: a custom LLM provider never receives them.
- `fallbackModelIds` are applied to the request as `fallbacks: [{ model }, ...]` **only when the list is non-empty**; an empty list is omitted. When `circuitBreaker` is on, `fallback_config.circuit_breaker_config` uses thresholds `percent_threshold: 200`, `failure_threshold: 20`.
- This keeps a call from going mute when the primary model is unavailable: the streamed chat request transparently uses the Gateway's fallback chain.

## Real-time translation is a non-goal

- AssemblyAI **Real-time translation** is **not** used to drive replies. It rewrites transcript text and adds latency, so reply language is decided per turn from the detected language and the supported set (see above) instead. It remains an option only for side-channel transcript translation, not for the voice cascade.

## Latency and keep-alive

- End-of-turn-to-audio latency is read from the existing `byo first media` log (`eotToFirstMediaMs`, plus `ttsFirstAudioMs` and `eotToLlmMs`); no new latency instrumentation was added.
- AAI TTS sends an explicit `KeepAlive` every 60 s on its WebSocket while open (`aaiTts.ts:45-48`); Node's `fetch` (undici) still pools the HTTP connections used for Gemini.

## Interruption and termination

- `SpeechStarted` during LLM/TTS aborts the LLM, sends Twilio `clear`, cancels TTS, and invalidates pending playback marks.
- Unheard/interrupted assistant text is not stored in conversation history.
- `end_call` speaks its optional message or a localized goodbye, waits for TTS delivery plus Twilio playback mark, then hangs up.
- Twilio stop/close, STT/TTS errors, max duration, and start failures all converge on idempotent teardown. Streaming sessions receive explicit termination.

## Security boundaries

- Twilio form webhooks retain per-account signature verification; `TWILIO_SKIP_SIGNATURE=1` works only outside production.
- Media WebSockets require the signed call token, must authenticate within five seconds, cap pre-start frames, disable compression, and cap messages at 64 KiB.
- Custom LLM base URLs must be credential-free public HTTPS URLs. Literal private/special IPs are rejected and DNS results must all be public; redirects are disabled.
- AssemblyAI/Gemini/customer LLM keys stay server-side and are omitted from snapshots, API responses, and boot fingerprints. The Gemini service-account JSON (`private_key`, `client_email`) stays in Railway `GEMINI_PLATFORM_API`, server-side; OAuth tokens are minted in-memory and never logged; no secret is echoed in diagnostics.

## Runtime variables

- Required: `ASSEMBLYAI_API_KEY`.
- Required only for Gemini TTS: `GEMINI_PLATFORM_API`. **Gemini Enterprise (Vertex AI): single-line service-account JSON** (`type=service_account`, `project_id`, `client_email`, `private_key`, ...; `cloud-platform` scope + `roles/aiplatform.user`, `aiplatform.googleapis.com` enabled), **no API key**. **`GEMINI_PLATFORM_API`, not `GCP_CREDENTIALS`.** A bare API key is still accepted (legacy Gemini API `x-goog-api-key`; not service account; `interactions`; `gemini-3.8-flash-tts` unsupported there). Store it in Railway only; never commit/log it; not in DB/API.
- Optional/runtime routing: `AAI_STREAMING_HOST`, `AAI_TTS_HOST`, `AAI_LLM_GATEWAY_URL`, `AAI_STT_MODE`, `AAI_VOICE_FOCUS`.
- Rollback: code = `git revert` + redeploy; DB = restore a pre-migration backup (columns + data) before redeploying the reverted code — `git revert` alone cannot restore the dropped `assemblyAgentId`/`voiceEngine` columns or remote IDs. Take the backup before applying migration `20261125_drop_legacy_voice`. No legacy host or engine flag remains.

## Verification boundary

- Automated gate at `d6f3e59`: backend 41 files / 376 tests, frontend 4 files / 20 tests, `tsc` and both production builds green. Railway deploy `cd09a429` SUCCESS; migration `20261125_drop_legacy_voice` applied at 2026-11-25T08:24:44Z, legacy columns absent from the production schema.
- Current gate at `e1bdd03`: backend 41 files / 407 tests, `npx tsc --noEmit` clean, frontend build green, GitHub Actions green, Railway deploy `43128538` SUCCESS, Cloudflare Pages deploy success.
- Post-deploy real call completed by the owner on 2026-11-25 (`callId=cmwvw6kep0001n62bimnebirx`): greeting, caller-language replies on confident turns, `end_call` (`toolCalls=1`, `reason=end_call`), recording request, `bargeIns=0`, no TTS errors, `eotToFirstMediaMs` 1.27–1.75 s. The 2026-11-18 plan and the cutover are closed.
- Language decisions are logged (`byo language decision`) with the raw transcript, confidence, decision reason and repeat flag; low confidence marks a turn `unclear` regardless of length and never vetoes a supported detected language (see Language selection above). Raw caller transcripts are logged in the clear for call diagnosis; this is owner-accepted, with PII and retention handled at the log store. A former defect spoke both the LLM text accompanying `end_call` and the localized goodbye, producing garbled trailing audio; it is fixed in this branch (`9dd3969`, `cab6b61`) — one message is spoken.
- A reply that does not reach the caller emits `byo reply skipped` with `{ callId, turnOrder, reason }`; reasons are `tts-unavailable`, `interrupted` (barge-in/abort), `empty-answer`, `ending`, and `llm-error`. An `empty-answer` turn also emits a normal `byo reply` event, so analysts must filter on the skip reason rather than counting `byo reply` alone.
- Owner-gated follow-ups: the exact EN → RU → EN → IT sequence, RU/AR calls via Gemini, and busy/forward. Gemini TTS is now verified in live calls (`ttsProvider:gemini`), replacing the earlier AAI-TTS-1-only state.
- New telemetry: `byo llm messages` records the exact system message and history-message count for each reply; `byo tts retry` records `{callId, attempt, status, delayMs}` for every Gemini 429/5xx retry before it succeeds or exhausts. Retries honor `Retry-After` (capped at 5 s, up to two attempts) and are abortable; only exhausted retries reach the non-fatal `TTS runtime error` fallback path.
