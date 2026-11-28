import { scriptLanguage } from "../voice/language.js";
import type { TranscriptSegment } from "./voiceConfigs.js";

// AssemblyAI batch STT response subset we use. Multichannel files carry one
// channel per speaker: channel 1 = customer, channel 2 = agent (verified live).
type AaiUtterance = {
  text?: unknown;
  channel?: unknown;
  start?: unknown;
  end?: unknown;
  confidence?: unknown;
};

export type AaiTranscript = {
  text?: unknown;
  audio_channels?: unknown;
  utterances?: AaiUtterance[];
};

function numOrNull(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function msToSeconds(value: unknown): number | null {
  const ms = numOrNull(value);
  return ms === null ? null : ms / 1000;
}

export function toTranscriptSegments(
  transcript: AaiTranscript,
): { text: string; segments: TranscriptSegment[]; language: string | null } {
  const channels = numOrNull(transcript.audio_channels) ?? 1;
  const segments: TranscriptSegment[] = [];
  for (const utterance of transcript.utterances ?? []) {
    if (typeof utterance.text !== "string" || utterance.text.trim() === "") continue;
    const channel = numOrNull(utterance.channel);
    const text = utterance.text.trim();
    segments.push({
      speaker: channels >= 2 ? (channel === 1 ? "customer" : channel === 2 ? "agent" : null) : null,
      channel,
      text,
      confidence: numOrNull(utterance.confidence),
      language: scriptLanguage(text),
      start: msToSeconds(utterance.start),
      end: msToSeconds(utterance.end),
    });
  }
  if (segments.length > 0) {
    return { text: segments.map((segment) => segment.text).join(" "), segments, language: segments.find((s) => s.language)?.language ?? null };
  }
  const flat = typeof transcript.text === "string" ? transcript.text.trim() : "";
  return {
    text: flat,
    segments: flat
      ? [{ speaker: null, channel: null, text: flat, confidence: null, language: scriptLanguage(flat), start: null, end: null }]
      : [],
    language: flat ? scriptLanguage(flat) : null,
  };
}

export async function transcribeRecording(opts: {
  apiKey: string;
  audio: ArrayBuffer;
  contentType?: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  maxPolls?: number;
  onProgress?: (status: string) => void;
}): Promise<{ text: string; segments: TranscriptSegment[]; language: string | null }> {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const baseUrl = opts.baseUrl ?? "https://api.assemblyai.com";
  const auth = { authorization: opts.apiKey };

  const upload = await doFetch(`${baseUrl}/v2/upload`, {
    method: "POST",
    headers: { ...auth, "content-type": opts.contentType ?? "application/octet-stream" },
    body: opts.audio,
  });
  if (!upload.ok) throw new Error(`AAI upload ${upload.status}`);
  const uploaded = await upload.json() as { upload_url?: unknown };
  if (typeof uploaded.upload_url !== "string") throw new Error("AAI upload returned no upload_url");

  const submit = await doFetch(`${baseUrl}/v2/transcript`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      audio_url: uploaded.upload_url,
      speech_models: ["assemblyai-stt-3-7"],
      multichannel: true,
      language_detection: true,
    }),
  });
  if (!submit.ok) throw new Error(`AAI transcript submit ${submit.status}`);
  const submitted = await submit.json() as { id?: unknown };
  if (typeof submitted.id !== "string") throw new Error("AAI transcript submit returned no id");

  const pollMs = opts.pollMs ?? 3000;
  const maxPolls = opts.maxPolls ?? 200;
  for (let poll = 0; poll < maxPolls; poll += 1) {
    await sleep(pollMs);
    const res = await doFetch(`${baseUrl}/v2/transcript/${submitted.id}`, { headers: auth });
    if (!res.ok) throw new Error(`AAI transcript poll ${res.status}`);
    const transcript = await res.json() as AaiTranscript & { status?: unknown; error?: unknown };
    const status = String(transcript.status ?? "");
    opts.onProgress?.(status);
    if (status === "completed") return toTranscriptSegments(transcript);
    if (status === "error") {
      throw new Error(typeof transcript.error === "string" ? transcript.error : `AAI transcript ${submitted.id} failed`);
    }
  }
  throw new Error(`AAI transcript ${submitted.id} did not finish after ${maxPolls} polls`);
}
