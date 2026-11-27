# Voice pipeline reliability (custom TTS) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the BYO cascade with the platform Gemini TTS survive a real multilingual call without dropping replies, and make the next control call diagnosable.

**Architecture:** Five independent, testable changes in the existing cascade: log the exact system message sent to the Gateway, add bounded 429 retry to the Gemini sentence queue, key playback marks per turn, suppress double speech on `end_call`, and bring `docs/voice-runtime.md` back in sync. No change to STT language routing or to the language-acceptance policy.

**Tech Stack:** TypeScript / Node 22, Fastify, Vitest, Prisma, AssemblyAI STT 3.7 + LLM Gateway, Gemini Interactions API (`gemini-3.8-flash-tts`), Twilio Media Streams.

**Spec:** `.opencode/session-memory.md` entries `2026-11-26` / `2026-11-27` (owner decisions and verified prod state) + evidence from Railway `byo language decision` / `byo reply` logs for call IDs `cmwyosd3e0001o32bvwasnrvy` and `cmwypeer20003o32bw6ipwgq2`. `docs/voice-runtime.md` is stale and is corrected by Task 5.

## Global Constraints

- BYO cascade is the only call path; no engine flag, no remote voice-agent bridge.
- **Do not change STT language routing or reintroduce the `language_confidence >= 0.6` gate.** Owner decision: `.opencode/session-memory.md:75` — *"do NOT keep changing STT/TTS routing"*. `chooseLanguage()` intentionally ignores confidence (`language.ts:40`) and `voice.language.test.ts:31-36` asserts this.
- Keep raw μ-law 8 kHz end to end; no transcoding. Keys stay server-side; no key in logs or snapshots.
- No new dependencies. `npx tsc --noEmit` and the full backend Vitest suite must pass at every task boundary (baseline 379/379 at HEAD `7233dbc`).
- `fallback_config.circuit_breaker_config.percent_threshold: 200` (`llm/chat.ts:52`) is **correct** per current Gateway docs (percent above p50 baseline; recommended 100–200) — do not "fix" it. `failure_threshold` is the 0–100 field.
- Log only the system message (first chat message), not full conversation history bodies: history can hold 8000 chars of caller data.
- Commit only with explicit user approval; commit steps below describe the intended commit for each task.

## Review Focus

- **STT returns `confidence: 1.0` on garbled short speech** (`he` at call 1 turn 5, `ja` at call 2 turn 9) → Task 1 logs the exact system message so the accepted language and the injected instruction are visible in production.
- **LLM writes mixed-language text despite `Reply in <Language>`** (call 2 turn 7: `languageCode=ru`, `ttsLanguage=ru`, but answer ends with Japanese `すみません…`) → Task 1 makes this provable; no code can force model adherence, so routing stays untouched.
- **Gemini returns 429 with a `Retry-After` hint mid-reply** (call 2 at `08:14:35.320`) → Task 2 retries once, keeps the remaining sentence queue, does not poison the provider for the rest of the call, and does not leave `agentSpeaking` stuck.
- **Two final STT turns arrive 835 ms apart** (call 2 at `08:14:31.097` and `.932`) → Task 3 keys marks by name so neither reply is silently discarded by a shared `markWaiter`.
- **LLM emits text and then `end_call` in the same stream** (known defect `voice-runtime.md:91`) → Task 4 speaks exactly one closing message.

---

### Task 1: Log the exact Gateway system message

**Files:**
- Modify: `backend/src/voice/byoBridge.ts` (`reply()`, ~349-364)
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Consumes: `buildMessages(systemPrompt, history, language, now)` → `ChatMessage[]` (`backend/src/voice/llm/messages.ts:13`).
- Produces: log event `byo llm messages` with fields `{ callId, turnOrder, languageCode, systemMessage, historyMessages, repeat }`. No consumer depends on it; it is the production diagnostics required by `.opencode/session-memory.md:75`.

- [ ] **Step 1: Write the failing test**

In `backend/test/voice.byoBridge.test.ts`, add a test that sets `llmEvents` to a short text + `done`, sends a `Turn` with `language_code: "ru"`, `language_confidence: 1`, `end_of_turn: true`, `turn_order: 1`, then asserts:

```ts
const log = ctx.deps.log.info as ReturnType<typeof vi.fn>;
const entry = log.mock.calls.map((c) => c[0]).find((o) => o?.message === "byo llm messages");
expect(entry).toMatchObject({ callId: "call-1", turnOrder: 1, languageCode: "ru", repeat: false });
expect(entry.systemMessage).toContain("Reply in Russian.");
expect(entry.systemMessage).toMatch(/Never claim you only speak one language; you can reply in any language\.$/);
expect(entry.systemMessage.indexOf("Current UTC date/time:")).toBeLessThan(entry.systemMessage.indexOf("Reply in Russian."));
expect(typeof entry.historyMessages).toBe("number");
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts -t "logs the system message"`
Expected: FAIL — no `byo llm messages` log entry.

- [ ] **Step 3: Implement the log emission**

In `reply()`, assign `const messages = buildMessages(...)` to a local before calling `chat`, emit `log.info({ callId: deps.callId, turnOrder, languageCode: language, systemMessage: messages[0].content, historyMessages: messages.length - 1, repeat }, "byo llm messages")`, then pass `messages` to `chat`. Keep the existing `repeat ? ... : systemPrompt` modifier verbatim.

- [ ] **Step 4: Verify**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts`
Expected: PASS, including all existing byoBridge tests.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): log the Gateway system message per reply"
```

---

### Task 2: Gemini 429 retry and playback recovery

**Files:**
- Modify: `backend/src/voice/tts/geminiTts.ts` (`GeminiTtsError` :11-19, `drain()` :53-114)
- Modify: `backend/src/voice/byoBridge.ts` (`handleTtsError` :150-163, `waitForPlayback` :278-306)
- Test: `backend/test/voice.geminiTts.test.ts`, `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- `GeminiTtsError` gains `readonly retryAfterMs: number | null`, parsed from the `Retry-After` response header (seconds) or from a `retry in <n>s` phrase in the body; `null` when absent. Constructor signature becomes `(status: number, body: string, retryAfterMs: number | null = null)`; existing two-argument call sites stay valid.
- `drain()` applies a bounded retry policy: at most **2 retries** for HTTP 429 or 5xx; delay `Math.min(retryAfterMs ?? 1000, 5000)` ms per attempt; abortable via the current `AbortController`; `onError` fires once only after retries are exhausted. Non-retryable statuses (401/403/3006-style error events) keep today's immediate `onError`.
- `waitForPlayback(session, markName, generation, timeoutMs = 25_000)` — raised from 15 s so two 5 s retries plus synthesis cannot time out a reply.
- `handleTtsError()` sets `agentSpeaking = false` in the same block that increments `speechGeneration`.

- [ ] **Step 1: Write the failing Gemini retry tests**

```ts
it("retries a 429 once using Retry-After and then streams audio", async () => {
  const fetchImpl = vi.fn()
    .mockResolvedValueOnce(new Response("rate limited", { status: 429, headers: { "retry-after": "0" } }))
    .mockResolvedValueOnce(new Response(sseBody([JSON.stringify({
      event_type: "step.delta", delta: { type: "audio", data: "AA==" },
    })])));
  const onAudio = vi.fn(); const onError = vi.fn();
  const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onAudio, onError, fetchImpl });
  tts.speak("hello");
  await tts.whenIdle();
  expect(fetchImpl).toHaveBeenCalledTimes(2);
  expect(onAudio).toHaveBeenCalledWith("AA==");
  expect(onError).not.toHaveBeenCalled();
});

it("does not retry a 403", async () => {
  const fetchImpl = vi.fn().mockResolvedValue(new Response("forbidden", { status: 403 }));
  const onError = vi.fn();
  const tts = openGeminiTts({ apiKey: "k", model: "m", voice: "Kore", onError, fetchImpl });
  tts.speak("hello");
  await vi.waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run backend/test/voice.geminiTts.test.ts -t "retries a 429"`
Expected: FAIL — only one fetch, `onError` called.

- [ ] **Step 3: Implement retry in `geminiTts.ts`**

Extend `GeminiTtsError` with `retryAfterMs` parsing. In `drain()`, wrap the existing fetch/stream body in an attempt loop: on `GeminiTtsError` with `status === 429 || status >= 500` and attempts remaining, `await new Promise(resolve => setTimeout(resolve, delay))` while checking `controller.signal.aborted`, then retry the same `text`; do not shift a new queue item. On exhausted retries or non-retryable error, call `opts.onError?.(err)` as today. `speak()` and `whenIdle()` signatures are unchanged.

- [ ] **Step 4: Write the failing byoBridge recovery test**

Override `openTts` so `speak()` calls `opts.onError(new Error("boom"))`, then send one normal `Turn` followed by a 2-character `Turn` ("ok"); assert a second `chatMessages` entry exists. Without the fix the short turn is swallowed by the `<3` backchannel filter because `agentSpeaking` stays true.

- [ ] **Step 5: Implement bridge recovery**

In `handleTtsError`, set `agentSpeaking = false` alongside `speechGeneration += 1`. Raise the `waitForPlayback` default timeout to `25_000` only; leave the 10 s goodbye and 8 s apology overrides unchanged.

- [ ] **Step 6: Verify**

Run: `npx vitest run backend/test/voice.geminiTts.test.ts backend/test/voice.byoBridge.test.ts`
Expected: PASS.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 7: Commit**

```bash
git add backend/src/voice/tts/geminiTts.ts backend/src/voice/byoBridge.ts \
        backend/test/voice.geminiTts.test.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): retry Gemini 429 and recover playback state"
```

---

### Task 3: Per-turn playback marks

**Files:**
- Modify: `backend/src/voice/byoBridge.ts` (`markWaiter` :123, `handleTtsError` :156, `teardown` :250, `waitForMark` :308-323, `interruptForSpeech` :430, `mark()` method)
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Replace `markWaiter: { name, resolve } | null` with `markWaiters: Map<string, (received: boolean) => void>`.
- `waitForMark(name: string): Promise<boolean>` registers a waiter under `name`; `mark(name: string)` resolves and deletes only that key; `resolveAllMarks(value: boolean)` resolves and clears every key (used by error, teardown, and barge-in).
- Mark names already produced by the bridge are unique per turn (`reply-${turnOrder}`, `goodbye`, `error-${turnOrder}`, greeting mark).

- [ ] **Step 1: Write the failing test**

With a chat stub that yields a text event only after a gate promise resolves, start two turns. Assert `deps.log.info` has one `byo reply` entry after `bridge.mark("reply-1")` and two after `bridge.mark("reply-2")`. Include an assertion that an unmatched `bridge.mark("reply-99")` changes nothing.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts -t "matches marks per turn"`
Expected: FAIL — the first reply is never committed after `reply-1`, or both are committed at once.

- [ ] **Step 3: Implement the map**

Replace the single slot with `markWaiters`; update `waitForMark`, the public `mark(name)`, `handleTtsError`, `teardown`, and `interruptForSpeech` to use `resolveAllMarks(false)`. Keep the existing 15 s per-mark timeout. Do not change `activeTurnMetrics` (it only labels first-audio telemetry).

- [ ] **Step 4: Verify**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts`
Expected: PASS.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): match Twilio marks per turn"
```

---

### Task 4: One spoken message on `end_call`

**Files:**
- Modify: `backend/src/voice/byoBridge.ts` (`reply()` :366-391 and :418-420)
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- `reply()` gains a local `endingReply = false`, set when an `end_call` tool_call is received. No signature change; `endWithGoodbye(text)` stays as-is.

- [ ] **Step 1: Write the failing test**

Set `llmEvents` to `[{ type: "text", text: "Bye bye." }, { type: "tool_call", id: "tc1", name: "end_call", args: JSON.stringify({ message: "See you" }) }]`. Send one turn, complete TTS, emit the `goodbye` mark. Assert `ttsSpeaks.map(s => s.text)` contains `"See you"` and does **not** contain `"Bye bye."`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts -t "end_call speaks one message"`
Expected: FAIL — both strings are spoken.

- [ ] **Step 3: Implement**

On `end_call`: set `endingReply = true`, call `tts.cancel()` and `sender.clear()` to drop any queued sentence audio, then `break`. Skip `splitter.flush()`, skip `waitForPlayback()` and the history/`agent_context` commit when `endingReply`, and go directly to `endWithGoodbye(endCallMessage || localizedGoodbye(language))`. Keep the existing `toolCalls += 1` counter and argument parsing.

- [ ] **Step 4: Verify**

Run: `npx vitest run backend/test/voice.byoBridge.test.ts`
Expected: PASS, including the existing `end_call` tests at :621-661.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): speak one message on end_call"
```

---

### Task 5: Bring documentation back in sync

**Files:**
- Modify: `docs/voice-runtime.md` (Language selection :30-40, TTS routing :42-49, Latency :61-64, Verification boundary :87-92)
- Modify: `backend/src/voice/stt/aaiStt.ts:45` (stale comment)

**Interfaces:** none.

- [ ] **Step 1: Write the check**

No Vitest test. Define the grep assertions that must hold after editing:

```bash
! rg -n "language_confidence >= 0.6|all real calls so far used AAI TTS-1|Carrying five prior turns|No dedicated keep-alive code" docs/voice-runtime.md backend/src/voice/stt/aaiStt.ts
rg -n "byo llm messages|confidence 1.0|Retry-After" docs/voice-runtime.md
```

- [ ] **Step 2: Run to verify it fails**

Run the first command above.
Expected: matches found (stale claims still present).

- [ ] **Step 3: Update the text**

Replace the 0.6 gate paragraph with: confidence is logged only; every speakable detected code is accepted; live calls show false positives at confidence 1.0 and correct short phrases at 0.235–0.415. Replace "all real calls used AAI TTS-1" with the verified Gemini TTS state (`ttsProvider:gemini`, `ttsLanguage` is bookkeeping — Gemini receives no language field). Add the two new log events (`byo llm messages`, Gemini retry) to the telemetry section. State that 60 s AAI KeepAlive exists (`aaiTts.ts:45-48`). Correct the comment at `aaiStt.ts:45` to say one prior turn.

- [ ] **Step 4: Verify**

Run both commands from Step 1. Expected: first exits 1 (no matches), second finds the new text.
Run: `npx vitest run backend/test/voice.messages.test.ts backend/test/voice.language.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add docs/voice-runtime.md backend/src/voice/stt/aaiStt.ts
git commit -m "docs(voice): sync runtime doc with shipped language and TTS behavior"
```

## Deferred (deliberately not in this plan)

- Reintroducing a confidence gate or changing `chooseLanguage` / `language_codes` / `previous_context_n_turns` — owner decision: do not change routing before the system message is logged and the next control call is read.
- Passing a language field to Gemini — not verified as supported by the Interactions API; Gemini infers from text. `ttsLanguage` stays bookkeeping.
- `repeat` branch is unreachable while Gemini can speak every code in `LANGUAGE_NAMES` (`.opencode/session-memory.md:72`). Changing it changes language policy — follow-up after Task 1 evidence.
- Seed-only `TtsConfig` registry (`gemini-3.8-flash-lite-tts` unselectable), `GOODBYE` covering 8 of ~39 languages, publish probes covering only the greeting language, `GOODBYE` data in `byoBridge.ts:74-83` — follow-ups, no production failure observed in these two calls.
- AAI `Cancelled` race (`aaiTts.ts:143-149`) and 3-session LRU eviction (`byoBridge.ts:183-187`) — pipeline-1 concerns, out of scope for the custom-TTS pipeline.
