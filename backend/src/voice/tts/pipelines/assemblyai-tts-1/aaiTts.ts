import WebSocket from "ws";

export type TtsWord = { word: string; start: number; end: number };

export type AaiTts = {
  speak(text: string): void;
  whenIdle(): Promise<void>;
  cancel(): void;
  close(): void;
};

export type AaiTtsOpts = {
  host: string;
  apiKey: string;
  voice: string;
  language: string;
  onAudio: (base64Mulaw: string) => void;
  onWords?: (words: TtsWord[]) => void;
  onError?: (err: Error) => void;
  onClose?: (code: number, reason: string) => void;
  WebSocketImpl?: typeof WebSocket;
  /** Request word boundaries; default true. */
  wordBoundaries?: boolean;
};

// Opens a Streaming TTS session and resolves once the server sends `Begin`
// (a rejected key/parameter arrives as `Error` instead, so open must surface it).
export async function openAaiTts(opts: AaiTtsOpts): Promise<AaiTts> {
  const Impl = opts.WebSocketImpl ?? WebSocket;
  const params = new URLSearchParams({
    voice_id: opts.voice,
    language: opts.language,
    encoding: "pcm_mulaw",
    sample_rate: "8000",
    word_boundaries: opts.wordBoundaries === false ? "false" : "true",
  });
  const ws = new Impl(`wss://${opts.host}/v1/ws?${params.toString()}`, {
    headers: { authorization: opts.apiKey },
  });

  let pending = 0;
  let cancelled = false;
  let closed = false;
  let ready = false;
  let closing = false;
  const idleWaiters: (() => void)[] = [];
  const keepAlive = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "KeepAlive" }));
  }, 60_000);
  keepAlive.unref?.();

  function settle() {
    if (pending > 0) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }

  ws.on("message", (data: WebSocket.RawData) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    const type = String(msg.type ?? "");
    if (type === "Audio") {
      // Audio already in flight when Cancel was sent belongs to the old reply.
      if (!cancelled && !closed) opts.onAudio(String(msg.audio ?? ""));
    } else if (type === "FlushDone") {
      pending = Math.max(0, pending - 1);
      settle();
    } else if (type === "WordBoundaries") {
      const words = (msg.words as TtsWord[] | undefined) ?? [];
      if (words.length) opts.onWords?.(words);
    } else if (type === "Cancelled") {
      cancelled = false;
    } else if (type === "Termination") {
      closing = true;
    } else if (type === "Error") {
      if (ready) opts.onError?.(new Error(String(msg.error ?? "TTS error")));
    }
  });
  ws.on("close", (code: number, reason: Buffer) => {
    const unexpected = ready && !closing;
    clearInterval(keepAlive);
    closed = true;
    pending = 0;
    settle();
    if (unexpected) opts.onClose?.(code, String(reason));
  });
  ws.on("error", (err: Error) => opts.onError?.(err));

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout;
    const onEarlyClose = () => fail(new Error("TTS closed before Begin"), false);
    const cleanup = () => {
      clearTimeout(timer);
      ws.off("message", onFirst);
      ws.off("close", onEarlyClose);
    };
    const fail = (err: Error, closeSocket = true) => {
      if (settled) return;
      settled = true;
      cleanup();
      clearInterval(keepAlive);
      closed = true;
      if (closeSocket) {
        try { ws.close(); } catch { /* already closed */ }
      }
      reject(err);
    };
    const onFirst = (data: WebSocket.RawData) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(data));
      } catch {
        return;
      }
      if (msg.type === "Begin") {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      } else if (msg.type === "Error") {
        fail(new Error(String(msg.error ?? "TTS rejected the session")));
      }
    };
    timer = setTimeout(() => fail(new Error("TTS Begin timeout")), 10_000);
    ws.on("message", onFirst);
    ws.once("close", onEarlyClose);
  });
  ready = true;

  return {
    speak(text) {
      if (ws.readyState !== WebSocket.OPEN || closed || !text.trim()) return;
      ws.send(JSON.stringify({ type: "Generate", text }));
      pending += 1;
      ws.send(JSON.stringify({ type: "Flush" }));
    },
    whenIdle() {
      if (pending === 0) return Promise.resolve();
      return new Promise<void>((resolve) => idleWaiters.push(resolve));
    },
    cancel() {
      if (ws.readyState !== WebSocket.OPEN || closed) return;
      cancelled = true;
      pending = 0;
      settle();
      ws.send(JSON.stringify({ type: "Cancel" }));
    },
    close() {
      clearInterval(keepAlive);
      if (ws.readyState !== WebSocket.OPEN || closed) return;
      closing = true;
      closed = true;
      try {
        ws.send(JSON.stringify({ type: "Terminate" }));
      } catch {
        /* already closing */
      }
      setTimeout(() => ws.close(), 2000).unref?.();
    },
  };
}
