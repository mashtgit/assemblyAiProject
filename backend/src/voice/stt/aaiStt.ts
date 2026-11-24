import WebSocket from "ws";

export type SttTurn = {
  transcript: string;
  endOfTurn: boolean;
  languageCode: string | null;
  languageConfidence: number | null;
  turnOrder: number;
};

export type SttSession = {
  sendAudio(buf: Buffer): void;
  update(opts: { agentContext?: string; keyterms?: string[]; languageCodes?: string[]; prompt?: string }): void;
  terminate(): void;
};

type SttOpts = {
  host: string;
  apiKey: string;
  mode: string;
  languageCodes: string[];
  keyterms: string[];
  voiceFocus: boolean;
  /** The agent's opening greeting, so the model knows what the caller answers. */
  agentContext: string;
  prompt?: string;
  onBegin?: (id: string, config: Record<string, unknown>) => void;
  onSpeechStarted?: () => void;
  onTurn?: (turn: SttTurn) => void;
  onError?: (err: Error, code?: string) => void;
  onClose?: (code: number, reason: string) => void;
  WebSocketImpl?: typeof WebSocket;
};

const MODEL = "assemblyai-stt-3-7-realtime-agent";

export function connectStt(opts: SttOpts): SttSession {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const params = new URLSearchParams({
    speech_model: MODEL,
    encoding: "pcm_mulaw",
    sample_rate: "8000",
    mode: opts.mode,
    language_detection: "true",
    // Carrying five prior turns biases STT toward an already-heard language.
    previous_context_n_turns: "1",
  });
  if (opts.languageCodes.length) params.set("language_codes", JSON.stringify(opts.languageCodes));
  if (opts.keyterms.length) params.set("keyterms_prompt", JSON.stringify(opts.keyterms));
  if (opts.agentContext) params.set("agent_context", opts.agentContext);
  if (opts.prompt) params.set("prompt", opts.prompt);
  if (opts.voiceFocus) params.set("voice_focus", "near-field");

  const ws = new Impl(`wss://${opts.host}/v3/ws?${params.toString()}`, {
    headers: { authorization: opts.apiKey },
  });
  let began = false;
  let closed = false;
  let terminateRequested = false;
  let terminateSent = false;
  const queue: Buffer[] = [];

  function sendTerminate(): void {
    if (terminateSent || ws.readyState !== WebSocket.OPEN || !began) return;
    terminateSent = true;
    ws.send(JSON.stringify({ type: "Terminate" }));
  }

  ws.on("message", (data: WebSocket.RawData) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const type = String(msg.type ?? "");
    if (type === "Begin") {
      began = true;
      // Flush anything queued while the socket was open but Begin hadn't arrived.
      for (const buf of queue.splice(0)) ws.send(buf);
      opts.onBegin?.(String(msg.id ?? ""), (msg.configuration as Record<string, unknown>) ?? {});
      if (terminateRequested) sendTerminate();
    } else if (type === "SpeechStarted") {
      opts.onSpeechStarted?.();
    } else if (type === "Turn") {
      opts.onTurn?.({
        transcript: String(msg.transcript ?? ""),
        endOfTurn: msg.end_of_turn === true,
        languageCode: msg.language_code ? String(msg.language_code) : null,
        languageConfidence: typeof msg.language_confidence === "number" ? msg.language_confidence : null,
        turnOrder: Number(msg.turn_order ?? 0),
      });
    } else if (type === "Error") {
      opts.onError?.(new Error(String(msg.error ?? "STT error")), String(msg.error_code ?? ""));
    } else if (type === "Termination") {
      closed = true;
    }
  });
  ws.on("close", (code: number, reason: Buffer) => {
    if (closed) return;
    closed = true;
    opts.onClose?.(code, String(reason));
  });
  ws.on("error", (err: Error) => {
    if (closed) return;
    opts.onError?.(err);
  });

  return {
    sendAudio(buf) {
      if (closed) return;
      if (ws.readyState === WebSocket.OPEN && began) ws.send(buf);
      else if (queue.length < 50) queue.push(buf); // ~1 s of speech before Begin
    },
    update(update) {
      if (ws.readyState !== WebSocket.OPEN || !began) return;
      const frame: Record<string, unknown> = { type: "UpdateConfiguration" };
      if (update.agentContext !== undefined) frame.agent_context = update.agentContext;
      if (update.keyterms !== undefined) frame.keyterms_prompt = update.keyterms;
      if (update.languageCodes !== undefined) frame.language_codes = update.languageCodes;
      if (update.prompt !== undefined) frame.prompt = update.prompt;
      ws.send(JSON.stringify(frame));
    },
    terminate() {
      if (closed) return;
      terminateRequested = true;
      queue.length = 0;
      try {
        sendTerminate();
      } catch {
        /* already closing */
      }
    },
  };
}
