# Voice runtime — implemented behavior

> **Status:** phases 0–3 implemented on 2026-11-21 (`ab1ddf0`, `81b2b81`).
> **Scope:** current production code. Phase 4 cutover/pilot and Phase 5 legacy removal are not started.
> **Plan/history:** `docs/superpowers/plans/2026-11-18-voice-cascade-and-tts-config.md`.

## Engine selection and Activate

- `VOICE_ENGINE=legacy` is the global rollback switch: every call uses the old AssemblyAI Voice Agent bridge.
- `VOICE_ENGINE=byo` respects `Agent.voiceEngine`. New agents are created as `byo`; existing legacy agents remain on legacy until explicitly migrated.
- Editing an active agent changes it to `draft`. `PUT status=active` is rejected.
- `POST /api/agents/:id/publish` (the **Activate** button) revalidates languages, keyterms, TTS provider/model/voice, required runtime keys, and probes the configured LLM. It then saves a key-free local snapshot and sets `status=active`.
- Activate never calls AssemblyAI Voice Agent create/update APIs. A legacy draft cannot be activated because its remote configuration is frozen and Activate would otherwise report a false success.

## BYO call path

1. Signed Twilio `POST /twilio/voice` resolves the tenant from the called number, creates/reuses the `Call`, and returns `<Connect><Stream>`.
2. TwiML includes `callId`, `agentId`, and an expiring HMAC token as nested `<Parameter>` values. `/media-stream` accepts `start` only when the token matches call+agent.
3. Twilio's 20 ms μ-law/8 kHz frames are grouped into 100 ms (800-byte) binary chunks for AssemblyAI streaming STT.
4. STT uses `assemblyai-stt-3-7-realtime-agent`, `mode=balanced` by default, language detection, optional language steering/keyterms/Voice Focus, and `agent_context`.
5. Each final STT turn calls an OpenAI-compatible streaming chat endpoint. AssemblyAI Gateway uses a raw API key; custom providers use `Bearer`. SSE text/tool-call fragments are accumulated safely.
6. Complete sentence chunks go to TTS and return raw base64 μ-law/8 kHz audio directly to Twilio—no transcoding.
7. A Twilio `mark` confirms real playback. Only then is assistant text committed to history and sent back to STT as `agent_context`.

## TTS routing

- AssemblyAI TTS-1: en/es/de/fr/it/pt, one lazy WebSocket session per language. The bridge caches at most three TTS sessions total per call; Gemini uses one shared HTTP queue.
- Gemini: `POST /v1beta/interactions`, streaming `step.delta` audio, one serialized HTTP request per sentence so audio order cannot interleave.
- AAI configured + supported language → AAI first; Gemini is an open-time fallback when its platform key exists.
- AAI configured + unsupported language → Gemini when available; otherwise English AAI with a warning.
- Gemini configured + supported AAI language → Gemini first, AAI open-time fallback.
- A runtime provider failure tears down the call once rather than replaying potentially duplicated speech.

## Interruption and termination

- `SpeechStarted` during LLM/TTS aborts the LLM, sends Twilio `clear`, cancels TTS, and invalidates pending playback marks.
- Unheard/interrupted assistant text is not stored in conversation history.
- `end_call` speaks its optional message or a localized goodbye, waits for TTS delivery plus Twilio playback mark, then hangs up.
- Twilio stop/close, STT/TTS errors, max duration, and start failures all converge on idempotent teardown. Streaming sessions receive explicit termination.

## Security boundaries

- Twilio form webhooks retain per-account signature verification; `TWILIO_SKIP_SIGNATURE=1` works only outside production.
- Media WebSockets require the signed call token, must authenticate within five seconds, cap pre-start frames, disable compression, and cap messages at 64 KiB.
- Custom LLM base URLs must be credential-free public HTTPS URLs. Literal private/special IPs are rejected and DNS results must all be public; redirects are disabled.
- AssemblyAI/Gemini/customer LLM keys stay server-side and are omitted from snapshots, API responses, and boot fingerprints.

## Runtime variables

- Required for BYO: `VOICE_ENGINE=byo`, `ASSEMBLYAI_API_KEY`.
- Required only for Gemini TTS: `GEMINI_PLATFORM_API`.
- Optional/runtime routing: `AAI_STREAMING_HOST`, `AAI_TTS_HOST`, `AAI_LLM_GATEWAY_URL`, `AAI_STT_MODE`, `AAI_VOICE_FOCUS`.
- `AAI_ENDPOINT_HOST` belongs only to the legacy rollback path.

## Verification boundary

- Automated gate at `81b2b81`: backend 347 tests, frontend 19 tests, both production builds green.
- The user owns real-call E2E checks: EN/IT/ES through AAI TTS; RU/AR through Gemini; greeting, normal reply, barge-in, `end_call`, recording/transcript, busy/forward, and latency/error logs.
- Phase 4 starts only after explicit user approval and successful real-call checks.
