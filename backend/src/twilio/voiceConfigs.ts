import type { Config } from "../config.js";
import { TwilioApiError } from "./client.js";

// Shared per-account voice configs, auto-provisioned by the backend.
// ponytail: one shared config per account (not per agent) — on-demand transcription
// needs no attach/detach, so sharing removes an entire class of conflicts.
// Our configs are found by unique_name; anything else in the account is never touched.
export const RECORDING_CONFIG_NAME = "callmax-rec";
export const TRANSCRIPTION_CONFIG_NAME = "callmax-trx";

const VOICE_BASE = "https://voice.twilio.com";

function basicAuthHeader(sid: string, token: string): string {
  return "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
}

async function throwIfError(res: Response, what: string): Promise<never> {
  const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
  throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `${what} ${res.status}`);
}

// --- flag transitions (pure: transcript requires record) ---
export interface MediaFlags {
  callRecord: boolean;
  callTranscript: boolean;
}

export interface ResolvedMediaFlags extends MediaFlags {
  autoEnabled: string[];
  autoDisabled: string[];
}

export function resolveMediaFlags(existing: MediaFlags, requested: MediaFlags): ResolvedMediaFlags {
  if (existing.callRecord && !requested.callRecord) {
    // record turned off -> transcript cannot survive without a recording
    return {
      callRecord: false,
      callTranscript: false,
      autoEnabled: [],
      autoDisabled: requested.callTranscript ? ["callTranscript"] : [],
    };
  }
  const callTranscript = requested.callTranscript;
  const callRecord = requested.callRecord || callTranscript;
  return {
    callRecord,
    callTranscript,
    autoEnabled: callTranscript && !requested.callRecord ? ["callRecord"] : [],
    autoDisabled: [],
  };
}

// --- transcript webhook payload ---
// Twilio is inconsistent about status casing: webhook examples show lowercase
// "completed"/"failed" while GET returns uppercase "COMPLETED". Compare case-insensitively.
export function isCompletedStatus(status: unknown): boolean {
  return String(status ?? "").toLowerCase() === "completed";
}

export function isFailedStatus(status: unknown): boolean {
  return String(status ?? "").toLowerCase() === "failed";
}

// --- voice CallStatus webhook ---
// Same casing trap as transcript statuses: compare + store lowercased.
const TERMINAL_CALL_STATUSES = ["completed", "failed", "busy", "no-answer", "canceled"];

export function normalizeCallStatus(status: unknown): string {
  return String(status ?? "").toLowerCase();
}

export function isTerminalCallStatus(status: unknown): boolean {
  return TERMINAL_CALL_STATUSES.includes(normalizeCallStatus(status));
}

export function joinTranscriptSentences(payload: { sentences?: Array<{ text?: unknown }> }): string {
  const list = payload.sentences ?? [];
  return list
    .map((s) => (typeof s.text === "string" ? s.text.trim() : ""))
    .filter((t) => t !== "")
    .join(" ");
}

export interface TranscriptSegment {
  speaker: "agent" | "customer" | null;
  channel: number | null;
  text: string;
  confidence: number | null;
  language: string | null;
  start: number | null;
  end: number | null;
}

interface TranscriptSentence {
  text?: unknown;
  audioChannelIndex?: unknown;
  participantIndex?: unknown;
  confidence?: unknown;
  languageCode?: unknown;
  startTimeSeconds?: unknown;
  endTimeSeconds?: unknown;
}

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

// ponytail: speaker comes from participantIndex -> participants[].type (Twilio attribution).
// Physical order: channel 1 = customer, channel 2 = agent (verified by live control call).
export function extractTranscriptSegments(payload: {
  participants?: Array<{ type?: unknown }>;
  sentences?: TranscriptSentence[];
}): TranscriptSegment[] {
  const parts = payload.participants ?? [];
  const out: TranscriptSegment[] = [];
  for (const s of payload.sentences ?? []) {
    if (typeof s.text !== "string" || s.text.trim() === "") continue;
    let speaker: TranscriptSegment["speaker"] = null;
    const p = typeof s.participantIndex === "number" ? parts[s.participantIndex] : undefined;
    const t = p?.type;
    if (t === "AI_AGENT" || t === "HUMAN_AGENT") speaker = "agent";
    else if (t === "CUSTOMER") speaker = "customer";
    out.push({
      speaker,
      channel: numOrNull(s.audioChannelIndex),
      text: s.text.trim(),
      confidence: numOrNull(s.confidence),
      language: typeof s.languageCode === "string" ? s.languageCode : null,
      start: numOrNull(s.startTimeSeconds),
      end: numOrNull(s.endTimeSeconds),
    });
  }
  return out;
}

// --- voice configuration provisioning ---
interface VoiceConfigSummary {
  id: string;
  unique_name: string;
  configuration: Record<string, unknown>;
}

async function listVoiceConfigs(
  kind: "Recording" | "Transcription", accountSid: string, authToken: string,
): Promise<VoiceConfigSummary[]> {
  const res = await fetch(`${VOICE_BASE}/v2/Configurations/${kind}?pageSize=100`, {
    headers: { authorization: basicAuthHeader(accountSid, authToken) },
  });
  if (!res.ok) await throwIfError(res, `list ${kind} configs`);
  const data = await res.json() as { content?: VoiceConfigSummary[] };
  return data.content ?? [];
}

export async function ensureRecordingConfig(
  accountSid: string, authToken: string, statusCallbackUrl: string,
): Promise<{ id: string; created: boolean }> {
  const found = (await listVoiceConfigs("Recording", accountSid, authToken))
    .find((c) => c.unique_name === RECORDING_CONFIG_NAME);
  if (found) return { id: found.id, created: false };
  const res = await fetch(`${VOICE_BASE}/v2/Configurations/Recording`, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/json" },
    body: JSON.stringify({
      unique_name: RECORDING_CONFIG_NAME,
      description: "CallMax shared recording configuration (auto-provisioned)",
      configuration: {
        configurationType: "Recording",
        // ponytail: dual always — batch transcription requires dual-channel anyway
        compositionPolicy: { channels: "dual", trim: "do-not-trim", track: "both" },
        callRecordingStatusCallback: { url: statusCallbackUrl, method: "POST", events: ["completed"] },
      },
    }),
  });
  if (!res.ok) await throwIfError(res, "create recording config");
  const data = await res.json() as { id: string };
  return { id: data.id, created: true };
}

export async function ensureTranscriptionConfig(
  accountSid: string, authToken: string, statusCallbackUrl: string,
): Promise<{ id: string; created: boolean }> {
  const found = (await listVoiceConfigs("Transcription", accountSid, authToken))
    .find((c) => c.unique_name === TRANSCRIPTION_CONFIG_NAME);
  // ponytail: Multilingual = Deepgram Nova 3 + language multi (Twilio Console "Multilingual language code")
  // Physical channel order verified by live control call (2026-09-17, mirrored labels):
  // channel 1 = customer, channel 2 = agent.
  const desired = {
    configurationType: "Transcription",
    transcriptionEngine: "deepgram",
    speechModel: "nova-3",
    language: "multi",
    transcriptionStatusCallback: { url: statusCallbackUrl, method: "POST" },
    participantDefaults: [
      { audioChannelIndex: 1, type: "CUSTOMER" },
      { audioChannelIndex: 2, type: "AI_AGENT" },
    ],
  };
  if (found) {
    const cur = found.configuration as {
      transcriptionEngine?: unknown; speechModel?: unknown; language?: unknown;
      transcriptionStatusCallback?: { url?: unknown };
      participantDefaults?: unknown;
    } | undefined;
    const matches = cur
      && cur.transcriptionEngine === desired.transcriptionEngine
      && cur.speechModel === desired.speechModel
      && cur.language === desired.language
      && cur.transcriptionStatusCallback?.url === statusCallbackUrl
      && JSON.stringify(cur.participantDefaults) === JSON.stringify(desired.participantDefaults);
    if (matches) return { id: found.id, created: false };
    // Self-heal legacy configs (e.g. twilio_managed/en-US) in place — same unique_name, no orphans.
    const res = await fetch(`${VOICE_BASE}/v2/Configurations/Transcription/${found.id}`, {
      method: "PUT",
      headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/json" },
      body: JSON.stringify({
        unique_name: TRANSCRIPTION_CONFIG_NAME,
        description: "CallMax shared batch transcription (auto-provisioned, multilingual)",
        configuration: desired,
      }),
    });
    if (!res.ok) await throwIfError(res, "update transcription config");
    return { id: found.id, created: false };
  }
  const res = await fetch(`${VOICE_BASE}/v2/Configurations/Transcription`, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/json" },
    body: JSON.stringify({
      unique_name: TRANSCRIPTION_CONFIG_NAME,
      description: "CallMax shared batch transcription (auto-provisioned, multilingual)",
      configuration: desired,
    }),
  });
  if (!res.ok) await throwIfError(res, "create transcription config");
  const data = await res.json() as { id: string };
  return { id: data.id, created: true };
}

// --- call-time recording + transcription ---
export function isNotEligibleError(err: unknown): boolean {
  return /not eligible for recording/i.test(String((err as Error)?.message ?? err ?? ""));
}

// Retries startCallRecording on the webhook-time race: our Recording POST can
// land while Twilio still has the call `ringing` (media-stream `start`/answer
// arrives ~100ms later — seen live 2026-10-09: POST completed 22ms before
// `start`, Twilio 400d "not eligible", no recording/transcript for the call).
// Retries are spaced to land after answer; returns null when the call never
// became recordable (e.g. caller hung up first) instead of throwing.
export async function startCallRecordingResilient(
  start: () => Promise<{ sid: string }>,
  delaysMs: number[] = [3000, 8000, 15000],
  sleepMs: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<{ sid: string } | null> {
  try {
    return await start();
  } catch (err) {
    if (!isNotEligibleError(err)) throw err;
  }
  for (const d of delaysMs) {
    await sleepMs(d);
    try {
      return await start();
    } catch (err) {
      if (!isNotEligibleError(err)) throw err;
    }
  }
  return null;
}

export async function startCallRecording(
  cfg: Config, accountSid: string, authToken: string,
  callSid: string, recordingConfigId: string, statusCallbackUrl: string,
): Promise<{ sid: string }> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}/Recordings.json`;
  const body = new URLSearchParams({
    RecordingConfigurationId: recordingConfigId,
    RecordingStatusCallback: statusCallbackUrl,
    RecordingStatusCallbackEvent: "completed",
    RecordingStatusCallbackMethod: "POST",
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) await throwIfError(res, "start call recording");
  const data = await res.json() as { sid: string };
  return { sid: data.sid };
}

export async function submitBatchTranscription(
  accountSid: string, authToken: string,
  transcriptionConfigId: string, sourceRecordingSid: string,
  customerAddress: string, agentAddress: string,
): Promise<{ id: string }> {
  const res = await fetch(`${VOICE_BASE}/v3/Transcriptions`, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/json" },
    body: JSON.stringify({
      transcriptionConfigurationId: transcriptionConfigId,
      sourceId: sourceRecordingSid,
      participants: [
        { audioChannelIndex: 1, type: "CUSTOMER", address: customerAddress },
        { audioChannelIndex: 2, type: "AI_AGENT", address: agentAddress },
      ],
    }),
  });
  if (!res.ok) await throwIfError(res, "submit batch transcription");
  const data = await res.json() as { transcription: { id: string } };
  return { id: data.transcription.id };
}
