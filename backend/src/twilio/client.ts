import type { Config } from "../config.js";

export class TwilioApiError extends Error {
  constructor(public status: number, public code: number | null, message: string) {
    super(message);
  }
}

function basicAuthHeader(sid: string, token: string): string {
  return "Basic " + Buffer.from(`${sid}:${token}`).toString("base64");
}

export interface IncomingPn {
  sid: string;                    // PN...
  phoneNumber: string;            // +1...
  voiceUrl: string | null;
  statusCallback: string | null;
  voiceCallerIdLookup: boolean;
  friendlyName: string | null;
}

export async function findIncomingPhoneNumber(
  cfg: Config, accountSid: string, authToken: string, e164: string
): Promise<IncomingPn | null> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(e164)}`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (res.status === 404) return null;
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const data = await res.json() as { incoming_phone_numbers: Array<{ sid: string; phone_number: string; voice_url: string | null; status_callback: string | null; voice_caller_id_lookup?: boolean; friendly_name: string | null }> };
  const hit = data.incoming_phone_numbers?.[0];
  if (!hit) return null;
  return {
    sid: hit.sid, phoneNumber: hit.phone_number,
    voiceUrl: hit.voice_url, statusCallback: hit.status_callback,
    voiceCallerIdLookup: Boolean(hit.voice_caller_id_lookup),
    friendlyName: hit.friendly_name,
  };
}

export interface UpdatePnInput {
  voiceUrl: string;
  statusCallback: string;
  voiceCallerIdLookup: boolean;
}

export async function updateIncomingPhoneNumber(
  cfg: Config, accountSid: string, authToken: string, pnSid: string, input: UpdatePnInput
): Promise<IncomingPn> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers/${pnSid}.json`;
  const body = new URLSearchParams({
    VoiceUrl: input.voiceUrl, VoiceMethod: "POST",
    StatusCallback: input.statusCallback, StatusCallbackMethod: "POST",
    VoiceCallerIdLookup: String(input.voiceCallerIdLookup),
  });
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { sid: string; phone_number: string; voice_url: string | null; status_callback: string | null; voice_caller_id_lookup?: boolean; friendly_name: string | null };
  return { sid: d.sid, phoneNumber: d.phone_number, voiceUrl: d.voice_url, statusCallback: d.status_callback, voiceCallerIdLookup: Boolean(d.voice_caller_id_lookup), friendlyName: d.friendly_name };
}

export interface CallPrice {
  price: string | null;
  priceUnit: string | null;
  duration: string | null;
}

export async function fetchCallPrice(
  cfg: Config, accountSid: string, authToken: string, callSid: string,
): Promise<CallPrice> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { price?: unknown; price_unit?: unknown; duration?: unknown };
  return {
    price: typeof d.price === "string" ? d.price : null,
    priceUnit: typeof d.price_unit === "string" ? d.price_unit : null,
    duration: typeof d.duration === "string" ? d.duration : null,
  };
}

export async function fetchCallerName(
  _cfg: Config, accountSid: string, authToken: string, e164: string,
): Promise<string | null> {
  // ponytail: Lookup v2 is a fixed host, not twilioApiBase (no EU variant for v2 lookup documented).
  const url = `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(e164)}?Fields=caller_name`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `twilio ${res.status}`);
  }
  const d = await res.json() as { caller_name?: { caller_name?: unknown } | null };
  const name = d.caller_name?.caller_name;
  return typeof name === "string" && name.trim() !== "" ? name : null;
}

export async function fetchRecordingMedia(
  cfg: Config, accountSid: string, authToken: string, recordingSid: string,
): Promise<{ bytes: ArrayBuffer; contentType: string }> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Recordings/${encodeURIComponent(recordingSid)}.mp3`;
  const res = await fetch(url, { headers: { authorization: basicAuthHeader(accountSid, authToken) } });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new TwilioApiError(res.status, null, text.slice(0, 200) || `recording media ${res.status}`);
  }
  const bytes = await res.arrayBuffer();
  return { bytes, contentType: res.headers.get("content-type") ?? "audio/mpeg" };
}

export async function deleteTwilioRecording(
  cfg: Config, accountSid: string, authToken: string, recordingSid: string,
): Promise<void> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Recordings/${encodeURIComponent(recordingSid)}.json`;
  const res = await fetch(url, {
    method: "DELETE",
    headers: { authorization: basicAuthHeader(accountSid, authToken) },
  });
  if (res.status === 404) return; // idempotent: already deleted in Console
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `delete recording ${res.status}`);
  }
}

export async function hangupTwilioCall(
  cfg: Config, accountSid: string, authToken: string, callSid: string,
): Promise<void> {
  const url = `${cfg.twilioApiBase}/2010-04-01/Accounts/${accountSid}/Calls/${encodeURIComponent(callSid)}.json`;
  const body = new URLSearchParams({ Status: "completed" });
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: basicAuthHeader(accountSid, authToken), "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (res.status === 404) return; // already ended in Twilio Console
  if (!res.ok) {
    const j = await res.json().catch(() => ({})) as { code?: number; message?: string };
    throw new TwilioApiError(res.status, j.code ?? null, j.message ?? `hangup call ${res.status}`);
  }
}

export function mapRecordingProxyError(twilioStatus: number): { http: number; code: string; message: string } {
  if (twilioStatus === 404) return { http: 404, code: "recording_not_found", message: "Recording not available in Twilio (deleted, still processing, or stored in external S3)." };
  if (twilioStatus === 401 || twilioStatus === 403) return { http: 502, code: "twilio_auth_failed", message: "Twilio rejected our media request. Re-save your SID/token in Numbers." };
  return { http: 502, code: "twilio_media_failed", message: "Twilio media fetch failed." };
}