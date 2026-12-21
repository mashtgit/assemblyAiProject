import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import { MulawChunker } from "./audio.js";
import { SentenceSplitter, sanitizeForSpeech } from "./sentence.js";
import { answerLanguage, answerSupportedLanguages, chooseLanguage, detectScript, greetingLanguage, LANGUAGE_NAMES, resolvePipelineVoice, scriptLanguage, ttsLanguageFor, ttsVoiceFor } from "./language.js";
import { connectStt, type SttSession, type SttTurn } from "./stt/aaiStt.js";
import type { AaiTts } from "./tts/pipelines/assemblyai-tts-1/aaiTts.js";
import type { GeminiTts } from "./tts/pipelines/gemini-tts/geminiTts.js";
import { pipelineIdFor, ttsCandidates, type TtsCandidate } from "./tts/router.js";
import { getAdapter } from "./tts/registry.js";
import type { PipelineId, TtsProviderParams, TtsVoiceMap } from "./tts/shared/contract.js";
import { CRM_TOOL_SCHEMAS, END_CALL_TOOL } from "./shared/tools/index.js";
import { streamChat, type ChatMessage } from "./llm/chat.js";
import { buildMessages, trimHistory } from "./llm/messages.js";
import { isAaiGateway } from "./llm/verify.js";
import type { ResolvedLlm } from "./llm/resolve.js";
import type { TtsProvider } from "./catalog.js";
import { assertPublicHttpsUrl } from "../utils/publicUrl.js";

export type TtsLike = AaiTts | GeminiTts;

export type ByoAgent = {
  name: string;
  systemPrompt: string;
  greeting: string;
  languageCodes: string[];
  keyterms: string[];
  // Trusted CRM scope snapshotted at bridge setup; null/absent = no CRM tools.
  agentId?: string | null;
  businessId?: string | null;
  // Business IANA timezone for the prompt's local clock; null = UTC only.
  businessTimeZone?: string | null;
  maxDurationSeconds: number;
  // Per-pipeline voice map keyed by TtsConfig.id | "default"; read, not written.
  ttsVoices?: TtsVoiceMap | null;
  // Selected pipeline id; pipelineId = ttsConfigId ?? "default".
  ttsConfigId?: string | null;
  ttsConfig?: {
    allowCrossProviderFallback?: boolean;
    fallbackPipelineId?: string | null;
    params?: TtsProviderParams | null;
  } | null;
};

export type BridgeSender = {
  media(base64Mulaw: string): void;
  clear(): void;
  mark(name: string): void;
};

// Trusted context built by the bridge from the agent row, never from LLM args.
export type CrmToolContext = {
  agentId: string;
  businessId: string;
  callId: string;
  correlationId: string;
  principal: { kind: "agent"; id: string };
};

export type CrmToolExecutor = (
  ctx: CrmToolContext,
  call: { tool: string; input: Record<string, unknown>; idempotencyKey?: string },
) => Promise<{ ok: boolean; data?: unknown; error?: string; idempotent?: boolean }>;

export type BridgeDeps = {
  agent: ByoAgent;
  callId: string;
  log: Pick<FastifyBaseLogger, "info" | "warn" | "error">;
  sender: BridgeSender;
  config: {
    aaiStreamingHost: string;
    aaiTtsHost: string;
    aaiSttMode: string;
    aaiVoiceFocus: boolean;
    assemblyAiApiKey: string;
    geminiPlatformApiKey: string;
    // Service account JSON string from GEMINI_PLATFORM_API (for Vertex AI SDK).
    geminiPlatformApiKeyJson?: string;
  };
  llm: ResolvedLlm;
  // Selected TTS pipeline. `provider` selects the adapter; `pipelineId` keys
  // per-pipeline voice + `params`.
  provider: TtsProvider;
  modelId: string;
  params?: TtsProviderParams;
  pipelineId?: PipelineId;
  allowCrossProviderFallback?: boolean;
  fallbackPipelineId?: string | null;
  // Fallback pipeline resolved from `fallbackPipelineId`; only used when allowCrossProviderFallback.
  fallbackPipeline?: TtsPipeline | null;
  onEnd: (reason: string) => void;
  onSttBegin?: (sessionId: string) => void;
  openStt?: (opts: Parameters<typeof connectStt>[0]) => SttSession;
  openTts?: (opts: {
    provider: TtsProvider;
    modelId: string;
    language: string;
    voice: string;
    params?: TtsProviderParams;
    pipelineId?: PipelineId;
    onAudio: (base64Mulaw: string) => void;
    onError: (err: Error) => void;
    onRetry?: (attempt: number, status: number, delayMs: number) => void;
  }) => Promise<TtsLike>;
  chat?: typeof streamChat;
  // When wired and the agent is business-bound, CRM tool schemas are exposed
  // and non-end_call tool calls are dispatched through this executor.
  executeCrmTool?: CrmToolExecutor;
  now?: () => number;
};

// One TTS pipeline instance (TtsConfig or the implicit "default" AAI pipeline).
export type TtsPipeline = {
  provider: TtsProvider;
  modelId: string;
  params: TtsProviderParams;
  pipelineId: PipelineId;
  allowCrossProviderFallback: boolean;
  fallbackPipelineId: string | null;
};

export type ByoBridge = {
  start(): Promise<void>;
  media(base64Mulaw: string): void;
  mark(name: string): void;
  speechStarted(): void;
  stop(reason: string): void;
};

const GOODBYE: Record<string, string> = {
  en: "Goodbye.",
  it: "Arrivederci.",
  es: "Adiós.",
  de: "Auf Wiedersehen.",
  fr: "Au revoir.",
  pt: "Adeus.",
  ru: "До свидания.",
  uk: "До побачення.",
  ar: "مع السلامة.",
  ja: "さようなら。",
  ko: "안녕히 가세요.",
  zh: "再见。",
};

const MAX_TTS_SESSIONS = 3;
const STT_PROMPT_MAX_CHARS = 1750;

// Cut at a char boundary, never leaving a dangling UTF-16 surrogate pair.
function safeSlice(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}

// Streaming STT caps `prompt` at 1750 chars. It describes the audio scene, not
// the agent's instructions: per the docs, `prompt` is an audio description and
// `agent_context` is the agent's own opening line.
function buildSttPrompt(agent: ByoAgent): string {
  const languages = agent.languageCodes.length
    ? ` The caller may speak: ${agent.languageCodes.join(", ")}.`
    : " The caller may speak any language.";
  const base = `Live phone call with an AI voice agent named ${agent.name}. The agent's opening line: "${agent.greeting.trim()}".`;
  return safeSlice(`${base}${languages}`, STT_PROMPT_MAX_CHARS);
}

export function createByoBridge(deps: BridgeDeps): ByoBridge {
  const { agent, log, sender, config } = deps;
  const chunker = new MulawChunker();
  const systemPrompt = agent.systemPrompt;
  let history: ChatMessage[] = [{ role: "assistant", content: agent.greeting }];
  const correlationId = randomUUID(); // one per call; shared by every CRM tool audit row
  const ttsSessions = new Map<string, TtsLike>();
  const markWaiters = new Map<string, (received: boolean) => void>();
  const failedProviders = new Set<TtsProvider>();
  let stt: SttSession | null = null;
  let currentLanguage = greetingLanguage(agent.languageCodes);
  let activeTtsProvider: TtsProvider = deps.provider;
  let activeTtsLanguage = currentLanguage;
  let agentSpeaking = false;
  let speechGeneration = 0;
  let bargeIns = 0;
  let toolCalls = 0;
  let ending = false;
  let llmAbort: AbortController | null = null;
  let maxTimer: NodeJS.Timeout | null = null;
  let activeTurnMetrics: {
    turnOrder: number;
    languageCode: string;
    eotAt: number;
    ttsRequestedAt: number | null;
    firstMediaLogged: boolean;
  } | null = null;

  function handleTtsAudio(base64Mulaw: string): void {
    const metrics = activeTurnMetrics;
    if (metrics && !metrics.firstMediaLogged) {
      const at = (deps.now ?? Date.now)();
      metrics.firstMediaLogged = true;
      log.info({
        callId: deps.callId,
        turnOrder: metrics.turnOrder,
        languageCode: metrics.languageCode,
        ttsFirstAudioMs: metrics.ttsRequestedAt === null ? null : at - metrics.ttsRequestedAt,
        eotToFirstMediaMs: at - metrics.eotAt,
        ttsProvider: activeTtsProvider,
        ttsLanguage: activeTtsLanguage,
      }, "byo first media");
    }
    sender.media(base64Mulaw);
  }

  function handleTtsRetry(attempt: number, status: number, delayMs: number): void {
    log.info({ callId: deps.callId, attempt, status, delayMs }, "byo tts retry");
  }

  function handleTtsError(provider: TtsProvider, err: Error): void {
    failedProviders.add(provider);
    log.error({ callId: deps.callId, err }, `TTS runtime error: ${String(err)}`);
    // A failed session's whenIdle() settles with an empty queue. Invalidate the
    // in-flight playback so its answer is never marked or committed as heard.
    // The agent is idle again, so short caller turns must not be filtered as
    // backchannels while no audio is playing.
    speechGeneration += 1;
    agentSpeaking = false;
    resolveAllMarks(false);
    for (const [key, session] of ttsSessions) {
      if (key.startsWith(`${provider}:`)) {
        session.close();
        ttsSessions.delete(key);
      }
    }
  }

  // Selected pipeline; allowCrossProviderFallback appends the resolved
  // `fallbackPipeline` (from `fallbackPipelineId`), nothing else.
  function selectedPipeline(): TtsPipeline {
    return {
      provider: deps.provider,
      modelId: deps.modelId,
      params: deps.params ?? agent.ttsConfig?.params ?? {},
      pipelineId: deps.pipelineId ?? agent.ttsConfigId ?? "default",
      allowCrossProviderFallback: deps.allowCrossProviderFallback ?? agent.ttsConfig?.allowCrossProviderFallback ?? false,
      fallbackPipelineId: deps.fallbackPipelineId ?? agent.ttsConfig?.fallbackPipelineId ?? null,
    };
  }

  async function ttsFor(language: string, pipeline: TtsPipeline = selectedPipeline()): Promise<TtsLike> {
    const candidates = ttsCandidates({
      provider: pipeline.provider,
      modelId: pipeline.modelId,
      language,
      allowCrossProviderFallback: pipeline.allowCrossProviderFallback,
      // `fallbackPipelineId` resolved to a fallback pipeline; only when allowCrossProviderFallback.
      fallback: pipeline.allowCrossProviderFallback && (deps.fallbackPipeline ?? null)
        ? {
            provider: deps.fallbackPipeline!.provider,
            modelId: deps.fallbackPipeline!.modelId,
            language,
            pipelineId: deps.fallbackPipeline!.pipelineId,
            params: deps.fallbackPipeline!.params,
          }
        : null,
    });
    let lastError: unknown;
    const tryOpen = async (candidate: TtsCandidate): Promise<TtsLike | null> => {
      if (candidate.warning) log.warn({ callId: deps.callId, language }, candidate.warning);
      const key = `${candidate.provider}:${candidate.provider === "gemini" ? "shared" : candidate.language}`;
      const existing = ttsSessions.get(key);
      if (existing) {
        activeTtsProvider = candidate.provider;
        activeTtsLanguage = candidate.language;
        return existing;
      }
      if (ttsSessions.size >= MAX_TTS_SESSIONS) {
        const [oldKey, old] = ttsSessions.entries().next().value as [string, TtsLike];
        old.close();
        ttsSessions.delete(oldKey);
      }
      const adapter = getAdapter(candidate.provider);
      const pipelineId = pipelineIdFor(candidate, agent, pipeline.pipelineId);
      // Per-pipeline voice: `agent.ttsVoices[pipelineId] ?? null`.
      const voice = ttsVoiceFor(adapter, resolvePipelineVoice(agent, pipelineId), candidate.language);
      // Per-pipeline provider params from TtsConfig.params; selected pipeline vs fallback.
      const params: TtsProviderParams = candidate.params ?? pipeline.params ?? {};
      try {
        const session = deps.openTts
          ? await deps.openTts({
              provider: candidate.provider,
              modelId: candidate.modelId,
              language: candidate.language,
              voice,
              params,
              pipelineId,
              onAudio: handleTtsAudio,
              onError: (err) => handleTtsError(candidate.provider, err),
              onRetry: handleTtsRetry,
            })
          : await defaultOpenTts(deps, candidate, params, voice, handleTtsAudio,
            (err) => handleTtsError(candidate.provider, err), handleTtsRetry);
        ttsSessions.set(key, session);
        activeTtsProvider = candidate.provider;
        activeTtsLanguage = candidate.language;
        log.info(
          { callId: deps.callId, provider: candidate.provider, modelId: candidate.modelId, language: candidate.language, voice, pipelineId },
          "byo tts open",
        );
        return session;
      } catch (err) {
        // An open failure is a provider failure too: track it, but never fall
        // back to another provider implicitly.
        lastError = err;
        failedProviders.add(candidate.provider);
        log.warn(
          { callId: deps.callId, provider: candidate.provider, language: candidate.language, err: String(err) },
          "TTS open failed; trying fallback",
        );
        return null;
      }
    };

    for (const candidate of candidates) {
      const opened = await tryOpen(candidate);
      if (opened) return opened;
    }
    throw lastError instanceof Error ? lastError : new Error("No usable TTS provider");
  }

  function speakWith(session: TtsLike, text: string): number {
    const spoken = sanitizeForSpeech(text);
    if (!spoken) return speechGeneration;
    agentSpeaking = true;
    if (activeTurnMetrics && activeTurnMetrics.ttsRequestedAt === null) {
      activeTurnMetrics.ttsRequestedAt = (deps.now ?? Date.now)();
    }
    const generation = ++speechGeneration;
    session.speak(spoken);
    return generation;
  }

  function teardown(reason: string) {
    if (ending) return;
    ending = true;
    agentSpeaking = false;
    speechGeneration += 1;
    resolveAllMarks(false);
    if (maxTimer) clearTimeout(maxTimer);
    llmAbort?.abort();
    for (const session of ttsSessions.values()) session.close();
    ttsSessions.clear();
    try {
      sender.clear();
    } catch {
      /* socket already gone */
    }
    stt?.terminate();
    log.info({ callId: deps.callId, reason }, "byo bridge teardown");
    deps.onEnd(reason);
  }

  function localizedGoodbye(language: string): string {
    return GOODBYE[language] ?? GOODBYE.en;
  }

  async function endWithGoodbye(text: string) {
    const tts = await ttsFor(currentLanguage).catch(() => null);
    if (tts) {
      const generation = speakWith(tts, text);
      await waitForPlayback(tts, "goodbye", generation, 10_000);
    }
    teardown("end_call");
  }

  async function waitForPlayback(
    session: TtsLike,
    markName: string,
    generation: number,
    timeoutMs = 25_000,
  ): Promise<boolean> {
    const delivered = await new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (value: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      void session.whenIdle().then(() => finish(true), () => finish(false));
    });
    if (!delivered) {
      if (generation === speechGeneration) agentSpeaking = false;
      log.error({ callId: deps.callId, markName }, "TTS delivery timed out");
      return false;
    }
    if (ending || generation !== speechGeneration) return false;
    const played = await waitForMark(markName, timeoutMs);
    if (generation === speechGeneration) agentSpeaking = false;
    if (!played) log.warn({ callId: deps.callId, markName }, "Twilio playback mark timed out");
    return played;
  }

  function resolveAllMarks(value: boolean): void {
    for (const resolve of markWaiters.values()) resolve(value);
    markWaiters.clear();
  }

  function waitForMark(name: string, timeoutMs: number): Promise<boolean> {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => finish(false), timeoutMs);
      timer.unref?.();
      const finish = (received: boolean) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        markWaiters.delete(name);
        resolve(received);
      };
      markWaiters.set(name, finish);
      sender.mark(name);
    });
  }

  async function reply(
    language: string,
    turnOrder: number,
    eotAt: number,
  ) {
    const controller = new AbortController();
    llmAbort = controller;
    const startedAt = (deps.now ?? Date.now)();
    activeTurnMetrics = {
      turnOrder,
      languageCode: language,
      eotAt,
      ttsRequestedAt: null,
      firstMediaLogged: false,
    };
    // `routeLanguage` (from chooseLanguage) stays unchanged; `answerLanguage`
    // is derived separately from the first LLM sentence; `ttsLanguage` is the
    // adapter-facing session language chosen by `languageMode`. No cross-pipeline effects.
    const routeLanguage = language;
    const pipeline = selectedPipeline();
    const adapter = getAdapter(pipeline.provider);
    const languageMode = adapter.capabilities.languageMode;
    const initialTts = await ttsFor(routeLanguage, pipeline).catch((err) => {
      log.error({ callId: deps.callId, err: String(err) }, "TTS session failed");
      return null;
    });
    if (!initialTts || ending) {
      log.info({ callId: deps.callId, turnOrder, reason: ending ? "ending" : "tts-unavailable" }, "byo reply skipped");
      return;
    }
    let tts: TtsLike = initialTts;

    const splitter = new SentenceSplitter();
    let answer = "";
    let playbackGeneration = 0;
    let shouldEndCall = false;
    let endingReply = false;
    let endCallMessage: string | null = null;
    let firstTokenAt = 0;
    let answerTracked = false;
    let answerLang = routeLanguage;
    let ttsLang = activeTtsLanguage;
    // pipeline-1 guard: the pinned adapter cannot speak the answer language,
    // so raw text would be read as garbage; a fallback phrase is spoken instead.
    let answerNotSpeakable = false;
    // pipeline 1: language declared by the model in the leading [xx] tag
    let declaredLanguage: string | null = null;
    const TTS_MISMATCH_PHRASE =
      "Sorry, I don't have a voice for that language yet — I can continue in English.";

    // After the FIRST LLM sentence (not the full answer), derive answerLanguage
    // by script; ambiguous Latin keeps route; unsupported -> en. `routeLanguage`
    // is untouched; `ttsLanguage` is derived via `ttsLanguageFor` + `languageMode`.
    function trackFirstSentence(sentence: string): boolean {
      if (answerTracked) return false;
      answerTracked = true;
      const spoken = sanitizeForSpeech(sentence);
      if (declaredLanguage && adapter.capabilities.canSpeak(declaredLanguage)) {
        // The model's own declaration wins: it describes the text it actually wrote.
        answerLang = declaredLanguage;
        ttsLang = declaredLanguage;
      } else {
        answerLang = answerLanguage(spoken, routeLanguage, agent.languageCodes, adapter);
        const ttsInfo = ttsLanguageFor(adapter, answerLang);
        ttsLang = ttsInfo.fellBack ? "en" : answerLang;
      }
      // Only a DECISIVE non-Latin script proves the model ignored the output
      // contract. Ambiguous Latin (English/Italian/...) keeps the route and must
      // NOT trigger the fallback — that would replace a valid translated reply.
      const rawScriptLang = scriptLanguage(spoken);
      answerNotSpeakable = rawScriptLang !== null && !adapter.capabilities.canSpeak(rawScriptLang);
      log.info({
        callId: deps.callId,
        turnOrder,
        routeLanguage,
        answerLanguage: answerLang,
        ttsLanguage: ttsLang,
        languageMode,
      }, "byo answer language");
      return true;
    }

    // Speak one sentence. `pinned` (AssemblyAI): on ttsLanguage mismatch, close
    // + reopen a pinned session with correct language + voice (reuse `ttsFor` /
    // `defaultOpenTts`, session reuse + MAX_TTS_SESSIONS + per-pipeline voice +
    // params). When the mismatch is an UNSPEAKABLE answer language (pipeline-1
    // guard), never send raw foreign text — speak the fallback phrase and drop
    // the rest. `auto` (Gemini): log only, it code-switches. `param`: pass
    // ttsLanguage to adapter (honest; not implemented).
    async function emitSentence(sentence: string): Promise<void> {
      const justTracked = trackFirstSentence(sentence);
      if (justTracked && languageMode === "pinned" && ttsLang !== activeTtsLanguage) {
        tts.close();
        for (const [key, value] of ttsSessions) {
          if (value === tts) ttsSessions.delete(key);
        }
        try {
          tts = await ttsFor(ttsLang, pipeline);
        } catch (err) {
          log.error(
            { callId: deps.callId, turnOrder, ttsLanguage: ttsLang, err: String(err) },
            "TTS pinned session reopen failed; not sending mismatched text",
          );
          return;
        }
      }
      // Any unspeakable answer (with or without a pinned-session reopen) is
      // spoken once as a fallback phrase; the rest of the answer is dropped.
      if (languageMode === "pinned" && answerNotSpeakable) {
        if (justTracked) {
          log.info(
            { callId: deps.callId, turnOrder, answerLanguage: answerLang, ttsLanguage: ttsLang },
            "tts-mismatch-fallback",
          );
          playbackGeneration = speakWith(tts, TTS_MISMATCH_PHRASE);
        }
        return;
      }
      playbackGeneration = speakWith(tts, sentence);
    }

    try {
      const chat = deps.chat ?? streamChat;
      const answerLanguages = answerSupportedLanguages(adapter, agent.languageCodes);
      const messages = buildMessages(
        systemPrompt,
        history,
        language,
        new Date(),
        {
          supportedCodes: agent.languageCodes,
          // pipeline-1 output contract: pinned adapter languages only (Gemini/auto -> none)
          answerLanguages,
          answerFallbackLanguage: "en",
          businessTimeZone: agent.businessTimeZone ?? undefined,
        },
      );
      log.info({
        callId: deps.callId,
        turnOrder,
        languageCode: language,
        systemMessage: messages[0].content,
        historyMessages: messages.length - 1,
      }, "byo llm messages");
      let tagBuffer = "";
      let tagChecked = answerLanguages.length === 0;
      const toolResults: ChatMessage[] = [];
      const crmToolsEnabled = Boolean(deps.executeCrmTool && agent.agentId && agent.businessId);
      const toolSchemas = crmToolsEnabled ? [END_CALL_TOOL, ...CRM_TOOL_SCHEMAS] : [END_CALL_TOOL];
      let pendingTool: { name: string; args: string; id?: string } | null = null;
      for (let toolRound = 0; toolRound < 4; toolRound += 1) {
        pendingTool = null;
        for await (const event of chat({
          llm: deps.llm,
          messages: [...messages, ...toolResults],
          tools: toolSchemas,
        signal: controller.signal,
        fallbacks: deps.llm.fallbackModelIds,
        circuitBreaker: deps.llm.circuitBreaker,
      })) {
        if (firstTokenAt === 0) firstTokenAt = (deps.now ?? Date.now)();
        if (event.type === "text") {
          let text = event.text;
          // pipeline 1: the model declares the actual reply language as a leading
          // [xx] tag; strip it before speech/history and use it for the pinned
          // TTS session. A tag split across streamed chunks is buffered.
          if (!tagChecked) {
            tagBuffer += text;
            const tag = tagBuffer.match(/^\[(en|es|de|fr|it|pt)\]/i);
            if (tag) {
              declaredLanguage = tag[1].toLowerCase();
              tagChecked = true;
              text = tagBuffer.slice(tag[0].length);
              tagBuffer = "";
            } else if (tagBuffer.length >= 4) {
              tagChecked = true;
              text = tagBuffer;
              tagBuffer = "";
            } else {
              continue;
            }
          }
          answer += text;
          for (const sentence of splitter.push(text)) {
            await emitSentence(sentence);
          }
        } else if (event.type === "tool_call" && event.name === "end_call") {
          toolCalls += 1;
          shouldEndCall = true;
          endingReply = true;
          tts.cancel();
          try {
            sender.clear();
          } catch {
            /* socket already gone */
          }
          try {
            const args = JSON.parse(event.args) as { message?: string };
            endCallMessage = args.message?.trim() || null;
          } catch {
            endCallMessage = null;
          }
          break;
        } else if (event.type === "tool_call") {
          pendingTool = { name: event.name, args: event.args, id: event.id };
          break;
        }
        }
        if (!pendingTool || endingReply || toolRound === 3) break;
        toolCalls += 1;
        let toolInput: Record<string, unknown> = {};
        try {
          const parsed = JSON.parse(pendingTool.args || "{}") as unknown;
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            toolInput = parsed as Record<string, unknown>;
          }
        } catch { /* malformed args: the executor validates the empty input */ }
        let toolResult: { ok?: unknown; data?: unknown; error?: unknown };
        try {
          toolResult = deps.executeCrmTool && agent.agentId && agent.businessId
            ? await deps.executeCrmTool(
                { agentId: agent.agentId, businessId: agent.businessId, callId: deps.callId, correlationId, principal: { kind: "agent", id: agent.agentId } },
                { tool: pendingTool.name, input: toolInput, idempotencyKey: pendingTool.id || undefined },
              )
            : { ok: false, error: "unknown_tool" };
        } catch {
          toolResult = { ok: false, error: "error" };
        }
        const summary = toolResult.ok ? (toolResult.data ?? {}) : { error: typeof toolResult.error === "string" ? toolResult.error : "error" };
        toolResults.push({ role: "user", content: `[Result of tool ${pendingTool.name}] ${JSON.stringify(summary)}` });
        if (controller.signal.aborted || ending) break;
      }
      const spokenAnswer = sanitizeForSpeech(answer);
      if (!endingReply) {
        for (const sentence of splitter.flush()) await emitSentence(sentence);
        if (spokenAnswer) {
          const played = await waitForPlayback(tts, `reply-${turnOrder}`, playbackGeneration);
          if (!played || controller.signal.aborted || ending) {
            log.info({ callId: deps.callId, turnOrder, reason: "interrupted" }, "byo reply skipped");
            return;
          }
          history = trimHistory([...history, { role: "assistant", content: spokenAnswer }]);
          // Give the model the agent half of the dialog so short answers ("yes",
          // "7pm") transcribe correctly on the next turn.
          stt?.update({ agentContext: spokenAnswer });
        } else {
          log.info({ callId: deps.callId, turnOrder, reason: "empty-answer" }, "byo reply skipped");
        }
      }
      log.info(
        {
          callId: deps.callId,
          turnOrder,
          languageCode: language,
          routeLanguage,
          answerLanguage: answerLang,
          ttsLanguage: activeTtsLanguage,
          answer: spokenAnswer,
          llmModel: deps.llm.model,
          eotToFirstTokenMs: firstTokenAt ? firstTokenAt - eotAt : null,
          llmFirstTokenMs: firstTokenAt ? firstTokenAt - startedAt : null,
          ttsProvider: activeTtsProvider,
          bargeIns,
          toolCalls,
        },
        "byo reply",
      );
    } catch (err) {
      if (controller.signal.aborted || ending) {
        log.info({ callId: deps.callId, turnOrder, reason: "interrupted" }, "byo reply skipped");
        return;
      }
      log.error({ callId: deps.callId, err: String(err) }, "LLM reply failed");
      log.info({ callId: deps.callId, turnOrder, reason: "llm-error" }, "byo reply skipped");
      const generation = speakWith(tts, "Sorry, I'm having trouble. Goodbye.");
      await waitForPlayback(tts, `error-${turnOrder}`, generation, 8000);
      teardown("llm-error");
      return;
    } finally {
      if (llmAbort === controller) llmAbort = null;
    }

    if (shouldEndCall) {
      await endWithGoodbye(endCallMessage || localizedGoodbye(language));
    }
  }

  function interruptForSpeech() {
    const wasSpeaking = agentSpeaking;
    if (!wasSpeaking && !llmAbort) return;
    agentSpeaking = false;
    if (wasSpeaking) bargeIns += 1;
    speechGeneration += 1;
    llmAbort?.abort();
    resolveAllMarks(false);
    if (!wasSpeaking) return;
    sender.clear();
    for (const session of ttsSessions.values()) session.cancel();
  }

  function onTurn(turn: SttTurn) {
    if (ending || !turn.endOfTurn) return;
    const text = turn.transcript.trim();
    if (!text) return;
    // Backchannels ("mm-hm") while the agent speaks must not start a reply.
    if (agentSpeaking && text.replace(/[^\p{L}\p{N}]/gu, "").length < 3) return;
    const decision = chooseLanguage(
      currentLanguage,
      turn.languageCode,
      greetingLanguage(agent.languageCodes),
      agent.languageCodes,
      text,
      getAdapter(deps.provider),
    );
    currentLanguage = decision.code;
    if (turn.languageCode && !(turn.languageCode in LANGUAGE_NAMES)) {
      log.warn(
        { callId: deps.callId, turnOrder: turn.turnOrder, detectedLanguage: turn.languageCode },
        "Unknown STT language code; using English name",
      );
    }
    log.info({
      callId: deps.callId,
      turnOrder: turn.turnOrder,
      transcript: text,
      detectedLanguage: turn.languageCode,
      languageConfidence: turn.languageConfidence,
      script: detectScript(text),
      accepted: decision.accepted,
      reason: decision.reason,
      language: decision.code,
    }, "byo language decision");
    // An interrupted reply leaves a user turn unanswered; mark it so the LLM
    // never sees two consecutive user messages (the marker is never spoken).
    if (history[history.length - 1]?.role === "user") {
      history = trimHistory([...history, { role: "assistant", content: "(answer interrupted)" }]);
    }
    history = trimHistory([...history, { role: "user", content: text }]);
    void reply(currentLanguage, turn.turnOrder, (deps.now ?? Date.now)());
  }

  return {
    async start() {
      try {
        if (!config.assemblyAiApiKey) throw new Error("ASSEMBLYAI_API_KEY missing");
        if (deps.provider === "gemini" && !hasGeminiKey(config, deps.params ?? {})) {
          throw new Error("GEMINI_PLATFORM_API missing");
        }
        if (!isAaiGateway(deps.llm.base_url)) await assertPublicHttpsUrl(deps.llm.base_url);
        stt = (deps.openStt ?? connectStt)({
          host: config.aaiStreamingHost,
          apiKey: config.assemblyAiApiKey,
          mode: config.aaiSttMode,
          keyterms: agent.keyterms,
          voiceFocus: config.aaiVoiceFocus,
          agentContext: agent.greeting,
          prompt: buildSttPrompt(agent),
          onBegin: (id, configuration) => {
            log.info({ callId: deps.callId, sttSessionId: id, model: configuration.model }, "byo STT ready");
            deps.onSttBegin?.(id);
          },
          onSpeechStarted: interruptForSpeech,
          onTurn,
          onError: (err) => {
            log.error({ callId: deps.callId, err: String(err) }, "STT error");
            teardown("stt-error");
          },
          onClose: (code, reason) => {
            log.info({ callId: deps.callId, code, reason }, "STT closed");
            teardown("stt-close");
          },
        });
        // TTS is optional for call setup: a broken TTS provider must not hang up
        // a caller before STT is live. STT/key/LLM failures above stay fatal.
        const greetingTts = await ttsFor(currentLanguage).catch((err) => {
          log.warn(
            { callId: deps.callId, err: String(err) },
            "Greeting TTS unavailable; continuing call without greeting audio",
          );
          return null;
        });
        if (greetingTts) {
          const greetingSplitter = new SentenceSplitter();
          const greetingChunks = [
            ...greetingSplitter.push(`${agent.greeting} `),
            ...greetingSplitter.flush(),
          ];
          let greetingGeneration = speechGeneration;
          for (const sentence of greetingChunks) {
            greetingGeneration = speakWith(greetingTts, sentence);
          }
          void waitForPlayback(greetingTts, "greeting", greetingGeneration).catch((err) => {
            log.error({ callId: deps.callId, err: String(err) }, "Greeting playback tracking failed");
          });
        }
        const maxDur = Number(agent.maxDurationSeconds ?? 180);
        if (maxDur >= 60 && maxDur <= 10800) {
          maxTimer = setTimeout(() => teardown("max-duration"), maxDur * 1000);
          maxTimer.unref?.();
        }
        log.info({ callId: deps.callId, language: currentLanguage, ttsProvider: deps.provider, pipelineId: selectedPipeline().pipelineId }, "byo bridge started");
      } catch (err) {
        teardown("start-error");
        throw err;
      }
    },
    media(base64Mulaw) {
      if (ending || !stt) return;
      for (const chunk of chunker.push(base64Mulaw)) stt.sendAudio(chunk);
    },
    mark(name) {
      markWaiters.get(name)?.(true);
    },
    speechStarted() {
      interruptForSpeech();
    },
    stop(reason) {
      teardown(reason);
    },
  };
}



// Real providers; tests inject `openTts` instead.
async function defaultOpenTts(
  deps: BridgeDeps,
  candidate: TtsCandidate,
  params: TtsProviderParams,
  voice: string,
  onAudio: (base64Mulaw: string) => void,
  onError: (err: Error) => void,
  onRetry: (attempt: number, status: number, delayMs: number) => void,
): Promise<TtsLike> {
  const adapter = getAdapter(candidate.provider);
  const adapterParams = mergeProviderKeys(deps, candidate.provider, params);
  const language = ttsLanguageFor(adapter, candidate.language).language;
  const session = await adapter.open({
    provider: candidate.provider,
    modelId: candidate.modelId,
    language,
    voice,
    params: adapterParams,
    onAudio,
    onError,
    onRetry,
  });
  return session as TtsLike;
}

// Per-pipeline key isolation + `TtsConfig.params`: caller-supplied keys win;
// platform keys (AssemblyAI key / GEMINI_PLATFORM_API / aaiTtsHost) fill gaps.
// AssemblyAI keys never reach Gemini and vice versa.
function mergeProviderKeys(
  deps: BridgeDeps,
  provider: TtsProvider,
  params: TtsProviderParams,
): TtsProviderParams {
  const out: TtsProviderParams = { ...params };
  if (provider === "assemblyai") {
    if (out.apiKey === undefined && deps.config.assemblyAiApiKey) out.apiKey = deps.config.assemblyAiApiKey;
    if (out.host === undefined && out.aaiTtsHost === undefined && deps.config.aaiTtsHost) out.host = deps.config.aaiTtsHost;
  }
  if (provider === "gemini") {
    const hasKey = out.GEMINI_PLATFORM_API ?? out.geminiPlatformApiKeyJson ?? out.geminiPlatformApiKey ?? out.apiKey ?? out.credentials;
    if (hasKey === undefined || hasKey === null || hasKey === "") {
      if (deps.config.geminiPlatformApiKeyJson) out.GEMINI_PLATFORM_API = deps.config.geminiPlatformApiKeyJson;
      else if (deps.config.geminiPlatformApiKey) out.geminiPlatformApiKey = deps.config.geminiPlatformApiKey;
    }
  }
  return out;
}

function hasGeminiKey(
  config: BridgeDeps["config"],
  params: TtsProviderParams,
): boolean {
  if (config.geminiPlatformApiKey || config.geminiPlatformApiKeyJson) return true;
  return Boolean(params.GEMINI_PLATFORM_API ?? params.geminiPlatformApiKeyJson ?? params.geminiPlatformApiKey ?? params.apiKey ?? params.credentials);
}