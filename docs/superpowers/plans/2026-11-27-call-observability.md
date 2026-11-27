# Call Observability Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the next control call diagnosable: log what STT actually heard, mark low-confidence detections as `unclear` even on longer utterances, and log every reply that never reaches playback.

**Architecture:** Two focused backend changes. `chooseLanguage` gains a confidence-only `unclear` trigger alongside the existing short-utterance rule. The bridge adds `transcript` to the language-decision log and emits a `byo reply skipped` event at each early return in `reply()`. No prompt or TTS routing changes.

**Tech Stack:** TypeScript / Fastify / Vitest / AssemblyAI STT 3.7 / Gemini TTS.

**Spec:** Owner agreement after the 2026-11-27 12:51 call (`cmwyzccuo0001qh2bt96q2t98`): add STT text to decision logs, treat `confidence < 0.30` as `unclear` regardless of length, and log skipped replies with a reason.

## Global Constraints

- Do NOT reintroduce a confidence acceptance gate: low confidence may only produce `reason: "unclear"` (ask to repeat), never silently keep a previous language.
- `Agent.languageCodes` semantics, English fallback, STT steering (`languageCodes: []`), system prompt sentences, and TTS routing stay unchanged.
- No new dependencies, no migration. `npx tsc --noEmit` clean; backend baseline 41 files / 399 tests.
- Do not push to `main` while a call may be active; integration push happens only after all checks pass.

## Review Focus

- `es 0.233` on a long Italian utterance → must become `unclear`, not `detected`; test in Task 1.
- `de 0.441` on a long correct utterance → must stay `detected`; test in Task 1.
- 11 decisions vs 8 replies in the traced call → every skipped reply must emit a reason; test in Task 2.
- STT text must be visible in `byo language decision` so a Twilio/AAI transcript mismatch can be proven; test in Task 2.

---

### Task 1: Low-confidence unclear trigger

**Files:**
- Modify: `backend/src/voice/language.ts:43-50`
- Test: `backend/test/voice.language.test.ts`

**Interfaces:** consumes existing `chooseLanguage` parameters; produces the same `LanguageDecision` shape with `reason: "unclear"` for low confidence.

- [ ] **Step 1: Write failing tests**

```ts
it("marks a long low-confidence utterance unclear", () => {
  expect(chooseLanguage("es", "es", 0.233, "en", [], "Che giorno è oggi?"))
    .toEqual({ code: "es", accepted: false, repeat: true, reason: "unclear" });
});
it("keeps a long utterance with confidence above 0.30 detected", () => {
  expect(chooseLanguage("de", "de", 0.334, "en", [], "Wo liegt die Stadt Minsk?"))
    .toEqual({ code: "de", accepted: true, repeat: false, reason: "detected" });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/voice.language.test.ts`
Expected: FAIL for the first test.

- [ ] **Step 3: Implement**

Extend the unclear condition to: `(confidence !== null && confidence < 0.30) || (confidence !== null && confidence < 0.35 && spoken.length < 12)`. Keep all other branches and the returned `code = previous || defaultCode`.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/voice.language.test.ts` → PASS.
Run: `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/language.ts backend/test/voice.language.test.ts
git commit -m "fix(voice): mark low-confidence turns unclear regardless of length"
```

---

### Task 2: Decision transcript and skipped-reply logging

**Files:**
- Modify: `backend/src/voice/byoBridge.ts` (`onTurn` decision log ~500-509, `reply()` early returns ~355-425)
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:** produces two log events:
- `byo language decision` gains `transcript: text`.
- `byo reply skipped` with `{ callId, turnOrder, reason }` where reason is one of `"tts-unavailable" | "interrupted" | "empty-answer" | "ending"`.

- [ ] **Step 1: Write failing tests**

```ts
it("logs the STT transcript in the language decision", async () => { /* assert decision log has transcript === "привет" */ });
it("logs a skipped reply when TTS cannot open", async () => { /* override openTts to reject; assert log reason "tts-unavailable" */ });
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Add `transcript: text` to the decision log object. In `reply()`, emit `log.info({ callId: deps.callId, turnOrder, reason }, "byo reply skipped")` immediately before each early return: `!tts || ending` → `tts-unavailable` (or `ending` when `ending` is true), `!played || controller.signal.aborted || ending` → `interrupted`, and the no-`spokenAnswer` path → `empty-answer`. Do not change any control flow, marks, history commits, or TTS behavior.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/voice.byoBridge.test.ts` → PASS.
Run: `npm test` → 41 files, ≥401 tests, all pass.
Run: `npx tsc --noEmit` → clean.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "fix(voice): log STT transcript and skipped replies"
```

## Verification before push

- Full backend suite green twice; `tsc --noEmit` clean.
- Per-task TDD and task reviews; final whole-branch review clean.
- Then commit this plan, push branch, open PR, wait for GitHub Actions, merge to `main`, and report Railway/Cloudflare deploy status.

## Deferred

- Passing confidence into the system prompt so the LLM can ignore a low-confidence hint — the new `unclear` path covers the traced failure without changing prompt wording.
- Live call with `languageCodes` filled to exercise English fallback — owner-gated; unit test already covers it.
- Railway draining period — infrastructure setting, not code.
