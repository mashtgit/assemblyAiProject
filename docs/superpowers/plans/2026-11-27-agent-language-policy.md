# Agent Language Policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every agent auto-detects the caller's language, replies in it when supported, replies in English when the language is outside its supported set, and asks for repetition/clarification when the meaning is unclear — with no language hardcoded in the prompt.

**Architecture:** Reuse `Agent.languageCodes` as the supported-reply-language set, stop sending it as STT steering so detection stays global, extend `chooseLanguage` with a decision reason and supported-set check, and replace the hardcoded language directive in `buildMessages` with a generic instruction built from variables. TTS capability fallback to English remains as the last filter.

**Tech Stack:** TypeScript / Node 22, Fastify, Vitest, AssemblyAI STT 3.7 (`language_code`, `language_confidence`), LLM Gateway, Gemini TTS, Twilio Media Streams.

**Spec:** Owner requirements from the 2026-11-27 conversation:
1. any created agent automatically detects the caller's language, supported or not;
2. supported language → reply in that language (`en→en`, `ru→ru`, `de→de`, …);
3. detected language not supported by the agent → reply in English;
4. meaning not understood → ask the caller to repeat/clarify;
5. no specific language hardcoded in the prompt; logic is global for all languages.

## Global Constraints

- No migration: `Agent.languageCodes` (`String[]`, max 10 ISO-639-1 codes) is reused as the supported-reply-language set. Empty array = all STT-detectable languages are supported.
- STT steering must be global: `language_codes` query param is only sent when steering is explicitly configured; this branch sends an empty steering list so unsupported languages remain detectable.
- English (`en`) is the fixed fallback language for unsupported detection. This is an owner requirement, not a per-agent option.
- Keep the language directive as the last system text, after `Current UTC date/time` (Gemini 3.x ordering, commit `7233dbc`).
- Do not reintroduce a `language_confidence >= 0.6` acceptance gate. Confidence may only mark a turn `unclear` for clarification.
- No new dependencies. `npx tsc --noEmit` clean; backend baseline 41 files / 390 tests.
- No active-call deploy during implementation: do not push to `main` until the verification section is complete.

## Review Focus

- **Mixed-language utterance** (`ru` greeting + `it` question) → generic instruction must let the model use the final request's language, with no hardcoded language name; test in Task 2.
- **Short garbled transcript with low confidence** (`Cavie`, 0.235) → `unclear` decision and clarification prompt, not an answer in a guessed language; test in Task 1 and Task 3.
- **Unsupported detected language** (`ka` when supported set is `en,ru`) → English reply, logged as `unsupported`; test in Task 1 and Task 3.
- **Correct short language at low confidence** (`de 0.334`, 25 chars) → still accepted, not forced into clarification; test in Task 1.
- **Existing single-language agent** (`languageCodes: ['en']`) → still answers in English and detects other languages instead of steering them away; test in Task 3.

---

### Task 1: Language decision with supported set and reason

**Files:**
- Modify: `backend/src/voice/language.ts:21-50`
- Test: `backend/test/voice.language.test.ts`

**Interfaces:**
- Consumes: `LANGUAGE_NAMES`, `canSpeakLanguage(code)` (`language.ts:29-32`).
- Produces:
  ```ts
  export type LanguageDecision = {
    code: string;
    accepted: boolean;
    repeat: boolean;
    reason: "detected" | "unsupported" | "unclear" | "fallback";
  };

  export function chooseLanguage(
    previous: string,
    detected: string | null,
    confidence: number | null,
    defaultCode: string,
    supportedCodes: string[],
    transcript: string,
  ): LanguageDecision;
  ```
- `supportedCodes.length === 0` means every speakable code is supported; otherwise only listed codes are supported. `en` is always treated as supported.
- `unclear`: `confidence !== null && confidence < 0.35` AND the transcript stripped of non-letter/non-number characters is shorter than 12 characters. Result code = `previous || defaultCode`, `accepted: false`, `repeat: true`.
- `unsupported`: `detected` is speakable but outside the supported set → `{ code: "en", accepted: false, repeat: false, reason: "unsupported" }`.
- `detected`: speakable and supported → accepted, `repeat: false`.
- `fallback`: `detected` is null and the turn is not unclear → `previous || defaultCode`, `repeat: false`.

- [ ] **Step 1: Write failing tests**

```ts
it("accepts a supported language even at low confidence", () => {
  expect(chooseLanguage("ru", "de", 0.334, "en", ["de", "ru"], "Wo liegt die Stadt Minsk?"))
    .toEqual({ code: "de", accepted: true, repeat: false, reason: "detected" });
});
it("replies in English when the detected language is not supported", () => {
  expect(chooseLanguage("ru", "ka", 0.9, "en", ["en", "ru"], "გამარჯობა"))
    .toEqual({ code: "en", accepted: false, repeat: false, reason: "unsupported" });
});
it("asks to repeat on a short low-confidence utterance", () => {
  expect(chooseLanguage("ru", "it", 0.235, "en", ["en", "ru"], "Cavie"))
    .toEqual({ code: "ru", accepted: false, repeat: true, reason: "unclear" });
});
it("supports all speakable languages when the supported set is empty", () => {
  expect(chooseLanguage("en", "ja", 0.4, "en", [], "こんにちは世界"))
    .toEqual({ code: "ja", accepted: true, repeat: false, reason: "detected" });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/voice.language.test.ts`
Expected: FAIL — wrong arity / missing `reason`.

- [ ] **Step 3: Implement `chooseLanguage`**

Replace the old body with the four branches above. Keep `canSpeakLanguage` and `languageName` unchanged. Update the stale comment at `language.ts:34-36` to describe the new policy.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/voice.language.test.ts`
Expected: PASS (all old tests updated for the new signature/reason too).
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/language.ts backend/test/voice.language.test.ts
git commit -m "feat(voice): add supported-language set and decision reason"
```

---

### Task 2: Generic language instruction in the system message

**Files:**
- Modify: `backend/src/voice/llm/messages.ts:13-41`
- Test: `backend/test/voice.messages.test.ts`

**Interfaces:**
- Consumes: `languageName` (`language.ts:16`), `LanguageDecision.reason` from Task 1.
- Produces:
  ```ts
  export function buildMessages(
    systemPrompt: string,
    history: ChatMessage[],
    languageCode: string,
    now: Date = new Date(),
    opts?: {
      detectedCode?: string | null;
      supportedCodes?: string[];
      reason?: "detected" | "unsupported" | "unclear" | "fallback";
    },
  ): ChatMessage[];
  ```
- The appended instruction must be built from variables only. Exact sentence set, in this order:
  1. `The speech-to-text hint for the caller's last message is <Detected>.`
  2. `Reply in <Target>.`
  3. `Supported reply languages: <Supported list>.` — list is `supportedCodes.map(languageName).join(", ")` or `all languages detected by speech-to-text` when empty; always include `English`.
  4. `If the caller's last message is clearly in another supported language, reply in that language instead.`
  5. `If it is clearly in a language outside the supported set, reply in English.`
  6. `If you cannot understand the meaning, ask the caller to repeat or clarify instead of guessing.`
  7. `Never claim you only speak one language; you can reply in any language.`
- When `opts.reason === "unclear"`, append one extra sentence before sentence 7: `The speech-to-text result was short and uncertain; if the caller's words do not make sense, ask them to repeat.`
- Keep `LANGUAGE_DIRECTIVE` filtering and the `[cleanPrompt, clock, instruction]` ordering unchanged.

- [ ] **Step 1: Write failing tests**

```ts
it("uses a generic language instruction with variables", () => {
  const content = buildMessages("prompt", [], "ru", new Date("2026-11-27T12:00:00Z"), {
    detectedCode: "it", supportedCodes: ["en", "ru"], reason: "detected",
  })[0].content;
  expect(content).toContain("The speech-to-text hint for the caller's last message is Italian.");
  expect(content).toContain("Reply in Russian.");
  expect(content).toContain("Supported reply languages: English, Russian.");
  expect(content).toContain("If it is clearly in a language outside the supported set, reply in English.");
  expect(content).not.toContain("The caller is speaking");
});
it("adds a clarification sentence for an unclear turn", () => {
  const content = buildMessages("prompt", [], "ru", new Date("2026-11-27T12:00:00Z"), {
    detectedCode: "it", supportedCodes: ["en", "ru"], reason: "unclear",
  })[0].content;
  expect(content).toContain("The speech-to-text result was short and uncertain");
  expect(content).toContain("ask them to repeat");
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/voice.messages.test.ts`
Expected: FAIL — new options ignored.

- [ ] **Step 3: Implement**

Add the optional `opts` parameter and build the instruction from the exact sentences above. Do not hardcode any caller language name. Update existing assertions that expect the old `The caller is speaking … Reply in …` text.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/voice.messages.test.ts`
Expected: PASS.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/llm/messages.ts backend/test/voice.messages.test.ts
git commit -m "feat(voice): build language instruction from variables"
```

---

### Task 3: Bridge wiring — global detection, supported set, clarification

**Files:**
- Modify: `backend/src/voice/byoBridge.ts` (STT connect ~481-489, `reply()` ~325-380, `onTurn()` ~470-500)
- Test: `backend/test/voice.byoBridge.test.ts`

**Interfaces:**
- Consumes: `chooseLanguage(...)` from Task 1, `buildMessages(..., opts)` from Task 2.
- Produces: `reply(language, turnOrder, eotAt, reason, repeat)` — `reason` is `LanguageDecision.reason`, `repeat` is `LanguageDecision.repeat`.
- STT connect receives `languageCodes: []` regardless of `agent.languageCodes` (global detection).
- `onTurn` calls `chooseLanguage(currentLanguage, turn.languageCode, turn.languageConfidence, greetingLanguage(agent.languageCodes), agent.languageCodes, text)`.
- `byo language decision` log gains `reason`.
- `reply()` passes `{ detectedCode: turn.languageCode, supportedCodes: agent.languageCodes, reason }` to `buildMessages`; the old hardcoded `The caller used a language you cannot speak…` preamble is removed.

- [ ] **Step 1: Write failing tests**

```ts
it("does not steer STT and uses agent languages as the supported set", async () => { /* assert openStt opts.languageCodes === [] for an agent with languageCodes ["en","ru"] */ });
it("replies in English when the detected language is unsupported", async () => { /* Turn language_code "ka", agent languageCodes ["en","ru"]; assert ttsSpeaks language "en" and decision log reason "unsupported" */ });
it("asks for clarification on a short low-confidence turn", async () => { /* Turn "Cavie", it 0.235; assert system message contains "short and uncertain" */ });
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Change the three call sites above. Keep `currentLanguage = decision.code` and the interrupted-answer marker unchanged. Keep all existing error/teardown/mark behavior intact.

- [ ] **Step 4: Verify**

Run: `npx vitest run test/voice.byoBridge.test.ts`
Expected: PASS.
Run: `npm test`
Expected: 41 files, ≥390 tests, all pass.
Run: `npx tsc --noEmit`
Expected: no errors.

- [ ] **Step 5: Commit**

```bash
git add backend/src/voice/byoBridge.ts backend/test/voice.byoBridge.test.ts
git commit -m "feat(voice): global language detection with supported-set fallback"
```

---

### Task 4: UI label and documentation

**Files:**
- Modify: `frontend/src/pages/dashboard/Agents.tsx:468` and `:484-487`
- Modify: `docs/voice-runtime.md` (Language selection section ~30-40)

**Interfaces:** none.

- [ ] **Step 1: Write the check**

No unit test. Grep assertions:

```bash
rg -n "Supported reply languages|Empty = all languages|unsupported caller language" frontend/src/pages/dashboard/Agents.tsx docs/voice-runtime.md
! rg -n "Empty = detect per call|only when language_confidence" frontend/src/pages/dashboard/Agents.tsx docs/voice-runtime.md
```

- [ ] **Step 2: Run to verify failure**

Run the first command.
Expected: no matches.

- [ ] **Step 3: Edit**

UI label: `Supported reply languages`. Hint: `Empty = all languages. Unsupported caller language → English reply. Unclear speech → agent asks to repeat.` Keep the Gemini/AAI TTS warning sentence.
Doc: replace the Language selection section with the four owner rules and the note that `languageCodes` is the supported set, not STT steering; remove stale confidence-gate wording if any remains.

- [ ] **Step 4: Verify**

Run both commands from Step 1. Expected: first finds the new text, second exits 1.
Run: `npx vitest run backend/test/voice.messages.test.ts backend/test/voice.language.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add frontend/src/pages/dashboard/Agents.tsx docs/voice-runtime.md
git commit -m "docs(voice): document global language policy"
```

## Verification before integration

- `npm test` in `backend/` must be green.
- `npx tsc --noEmit` in `backend/` must be clean.
- Frontend build (`npm run build` in `frontend/`) must pass.
- Do not push to `main` while a call may be active; push only after these checks, then watch GitHub Actions and Railway deployment status.
- Control-call matrix after deploy: `en→en`, `ru→ru`, `de→de`, mixed `ru+it` → language of final request, `ka` → English, short garbled → repeat request.

## Deferred

- Confidence gate as an acceptance threshold — explicitly rejected; confidence only marks `unclear`.
- Script/heuristic language detection on transcript — LLM reads the transcript and can decide within the supported set; avoid extra dependency.
- Separate `supportedLanguageCodes` DB column — `Agent.languageCodes` is reused; a new column would need a migration and is not required for the stated behavior.
- Railway draining period / deploy window — infrastructure setting, not part of this code change; coordinate deploys outside active calls.
