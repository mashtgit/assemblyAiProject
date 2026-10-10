import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECORDING_CONFIG_NAME,
  TRANSCRIPTION_CONFIG_NAME,
  extractTranscriptSegments,
  isCompletedStatus,
  isFailedStatus,
  isTerminalCallStatus,
  isNotEligibleError,
  joinTranscriptSentences,
  resolveMediaFlags,
  ensureRecordingConfig,
  ensureTranscriptionConfig,
  startCallRecording,
  startCallRecordingResilient,
  submitBatchTranscription,
} from "../src/twilio/voiceConfigs.js";

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);
const CALL_SID = "CA" + "b".repeat(32);
const CB = "https://backend-callmax-env.up.railway.app";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

describe("resolveMediaFlags", () => {
  const F = { callRecord: false, callTranscript: false };

  it("auto-enables record when only transcript is requested", () => {
    const out = resolveMediaFlags(F, { callRecord: false, callTranscript: true });
    expect(out).toEqual({ callRecord: true, callTranscript: true, autoEnabled: ["callRecord"], autoDisabled: [] });
  });

  it("cascades transcript off when record is turned off", () => {
    const out = resolveMediaFlags(
      { callRecord: true, callTranscript: true },
      { callRecord: false, callTranscript: true },
    );
    expect(out).toEqual({ callRecord: false, callTranscript: false, autoEnabled: [], autoDisabled: ["callTranscript"] });
  });

  it("keeps record on when only transcript is turned off", () => {
    const out = resolveMediaFlags(
      { callRecord: true, callTranscript: true },
      { callRecord: true, callTranscript: false },
    );
    expect(out).toEqual({ callRecord: true, callTranscript: false, autoEnabled: [], autoDisabled: [] });
  });

  it("leaves both off untouched", () => {
    expect(resolveMediaFlags(F, F)).toEqual({ ...F, autoEnabled: [], autoDisabled: [] });
  });

  it("heals broken invariant transcript-without-record by enabling record", () => {
    const out = resolveMediaFlags(
      { callRecord: false, callTranscript: true },
      { callRecord: false, callTranscript: true },
    );
    expect(out.callRecord).toBe(true);
    expect(out.autoEnabled).toEqual(["callRecord"]);
  });
});

describe("joinTranscriptSentences", () => {
  it("joins sentence texts with spaces", () => {
    expect(joinTranscriptSentences({
      sentences: [{ text: "Hi, I'm calling." }, { text: "About my order." }],
    })).toBe("Hi, I'm calling. About my order.");
  });

  it("returns empty string when no sentences", () => {
    expect(joinTranscriptSentences({})).toBe("");
    expect(joinTranscriptSentences({ sentences: [] })).toBe("");
  });
});

describe("transcript status casing (Twilio webhook lowercase vs GET uppercase)", () => {
  it("treats COMPLETED/completed/Completed as completed", () => {
    expect(isCompletedStatus("completed")).toBe(true);
    expect(isCompletedStatus("COMPLETED")).toBe(true);
    expect(isCompletedStatus("Completed")).toBe(true);
    expect(isCompletedStatus("failed")).toBe(false);
    expect(isCompletedStatus(undefined)).toBe(false);
  });

  it("treats FAILED/failed as failed", () => {
    expect(isFailedStatus("failed")).toBe(true);
    expect(isFailedStatus("FAILED")).toBe(true);
    expect(isFailedStatus("completed")).toBe(false);
  });

  it("treats voice CallStatus terminal values case-insensitively", () => {
    expect(isTerminalCallStatus("completed")).toBe(true);
    expect(isTerminalCallStatus("COMPLETED")).toBe(true);
    expect(isTerminalCallStatus("Failed")).toBe(true);
    expect(isTerminalCallStatus("BUSY")).toBe(true);
    expect(isTerminalCallStatus("no-answer")).toBe(true);
    expect(isTerminalCallStatus("Canceled")).toBe(true);
    expect(isTerminalCallStatus("ringing")).toBe(false);
    expect(isTerminalCallStatus("in-progress")).toBe(false);
    expect(isTerminalCallStatus(undefined)).toBe(false);
  });
});

describe("extractTranscriptSegments", () => {
  const participants = [
    { type: "AI_AGENT", address: "+10000000001", audioChannelIndex: 1 },
    { type: "CUSTOMER", address: "+10000000002", audioChannelIndex: 2 },
  ];

  it("maps participantIndex to agent/customer speakers", () => {
    expect(extractTranscriptSegments({
      participants,
      sentences: [
        { text: "Wie kann ich helfen?", participantIndex: 0, audioChannelIndex: 1, confidence: 0.9, languageCode: "de", startTimeSeconds: 0.1, endTimeSeconds: 1.5 },
        { text: "Guten Tag.", participantIndex: 1, audioChannelIndex: 2, confidence: 0.4, languageCode: "de", startTimeSeconds: 1.6, endTimeSeconds: 2.2 },
      ],
    })).toEqual([
      { speaker: "agent", channel: 1, text: "Wie kann ich helfen?", confidence: 0.9, language: "de", start: 0.1, end: 1.5 },
      { speaker: "customer", channel: 2, text: "Guten Tag.", confidence: 0.4, language: "de", start: 1.6, end: 2.2 },
    ]);
  });

  it("leaves speaker null when participants are missing, keeps channel", () => {
    expect(extractTranscriptSegments({
      sentences: [{ text: "Hello?", audioChannelIndex: 2 }],
    })).toEqual([
      { speaker: null, channel: 2, text: "Hello?", confidence: null, language: null, start: null, end: null },
    ]);
  });

  it("skips empty/non-string texts and returns [] when no sentences", () => {
    expect(extractTranscriptSegments({
      participants,
      sentences: [{ text: "  " }, { text: 42 }, {}],
    })).toEqual([]);
    expect(extractTranscriptSegments({})).toEqual([]);
  });
});

describe("ensureTranscriptionConfig", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("reuses the existing multilingual config without PUTing", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({
      content: [{
        id: "voice_transcriptionconfiguration_xxx",
        unique_name: TRANSCRIPTION_CONFIG_NAME,
        configuration: {
          configurationType: "Transcription",
          transcriptionEngine: "deepgram",
          speechModel: "nova-3",
          language: "multi",
          transcriptionStatusCallback: { url: `${CB}/twilio/transcript`, method: "POST" },
          participantDefaults: [
            { audioChannelIndex: 1, type: "CUSTOMER" },
            { audioChannelIndex: 2, type: "AI_AGENT" },
          ],
        },
      }],
    }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await ensureTranscriptionConfig(SID, TOKEN, `${CB}/twilio/transcript`);
    expect(out).toEqual({ id: "voice_transcriptionconfiguration_xxx", created: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/v2/Configurations/Transcription");
  });

  it("migrates a legacy twilio_managed config to multilingual via PUT", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({
        content: [{
          id: "voice_transcriptionconfiguration_xxx",
          unique_name: TRANSCRIPTION_CONFIG_NAME,
          configuration: {
            configurationType: "Transcription",
            transcriptionEngine: "twilio_managed",
            language: "en-US",
            transcriptionStatusCallback: { url: `${CB}/twilio/transcript`, method: "POST" },
            participantDefaults: [
              { audioChannelIndex: 1, type: "AI_AGENT" },
              { audioChannelIndex: 2, type: "CUSTOMER" },
            ],
          },
        }],
      }))
      .mockResolvedValueOnce(json({ id: "voice_transcriptionconfiguration_xxx" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await ensureTranscriptionConfig(SID, TOKEN, `${CB}/twilio/transcript`);
    expect(out).toEqual({ id: "voice_transcriptionconfiguration_xxx", created: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://voice.twilio.com/v2/Configurations/Transcription/voice_transcriptionconfiguration_xxx");
    expect(init.method).toBe("PUT");
    const body = JSON.parse(String(init.body));
    expect(body.configuration.transcriptionEngine).toBe("deepgram");
    expect(body.configuration.speechModel).toBe("nova-3");
    expect(body.configuration.language).toBe("multi");
  });

  it("creates the shared config with multilingual engine and CUSTOMER/AI_AGENT mapping", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ content: [] }))
      .mockResolvedValueOnce(json({ id: "voice_transcriptionconfiguration_new" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await ensureTranscriptionConfig(SID, TOKEN, `${CB}/twilio/transcript`);
    expect(out).toEqual({ id: "voice_transcriptionconfiguration_new", created: true });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://voice.twilio.com/v2/Configurations/Transcription");
    expect(init.method).toBe("POST");
    const body = JSON.parse(String(init.body));
    expect(body.unique_name).toBe(TRANSCRIPTION_CONFIG_NAME);
    expect(body.configuration.configurationType).toBe("Transcription");
    expect(body.configuration.transcriptionEngine).toBe("deepgram");
    expect(body.configuration.speechModel).toBe("nova-3");
    expect(body.configuration.language).toBe("multi");
    expect(body.configuration.transcriptionStatusCallback).toEqual({ url: `${CB}/twilio/transcript`, method: "POST" });
    expect(body.configuration.participantDefaults).toEqual([
      { audioChannelIndex: 1, type: "CUSTOMER" },
      { audioChannelIndex: 2, type: "AI_AGENT" },
    ]);
  });

  it("heals a config with mirrored participantDefaults via PUT", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({
        content: [{
          id: "voice_transcriptionconfiguration_xxx",
          unique_name: TRANSCRIPTION_CONFIG_NAME,
          configuration: {
            configurationType: "Transcription",
            transcriptionEngine: "deepgram",
            speechModel: "nova-3",
            language: "multi",
            transcriptionStatusCallback: { url: `${CB}/twilio/transcript`, method: "POST" },
            participantDefaults: [
              { audioChannelIndex: 1, type: "AI_AGENT" },
              { audioChannelIndex: 2, type: "CUSTOMER" },
            ],
          },
        }],
      }))
      .mockResolvedValueOnce(json({ id: "voice_transcriptionconfiguration_xxx" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await ensureTranscriptionConfig(SID, TOKEN, `${CB}/twilio/transcript`);
    expect(out).toEqual({ id: "voice_transcriptionconfiguration_xxx", created: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(init.method).toBe("PUT");
    expect(url).toContain("/v2/Configurations/Transcription/voice_transcriptionconfiguration_xxx");
    const body = JSON.parse(String(init.body));
    expect(body.configuration.participantDefaults).toEqual([
      { audioChannelIndex: 1, type: "CUSTOMER" },
      { audioChannelIndex: 2, type: "AI_AGENT" },
    ]);
  });

  it("throws with status on 401", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      json({ code: 20003, message: "Authenticate" }, 401),
    ) as unknown as typeof fetch;
    await expect(ensureTranscriptionConfig(SID, TOKEN, `${CB}/twilio/transcript`))
      .rejects.toMatchObject({ status: 401 });
  });
});

describe("ensureRecordingConfig", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("creates a dual/both config with completed-only callback", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ content: [] }))
      .mockResolvedValueOnce(json({ id: "voice_recordingconfiguration_new" }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await ensureRecordingConfig(SID, TOKEN, `${CB}/twilio/recording-callback`);
    expect(out).toEqual({ id: "voice_recordingconfiguration_new", created: true });
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe("https://voice.twilio.com/v2/Configurations/Recording");
    const body = JSON.parse(String(init.body));
    expect(body.unique_name).toBe(RECORDING_CONFIG_NAME);
    expect(body.configuration.compositionPolicy).toEqual({ channels: "dual", trim: "do-not-trim", track: "both" });
    expect(body.configuration.callRecordingStatusCallback).toEqual({
      url: `${CB}/twilio/recording-callback`, method: "POST", events: ["completed"],
    });
  });
});

describe("startCallRecording", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("POSTs form-encoded with the recording configuration id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ sid: "RE" + "c".repeat(32) }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const cfg = { twilioApiBase: "https://api.twilio.com" } as never;
    const out = await startCallRecording(cfg, SID, TOKEN, CALL_SID, "voice_recordingconfiguration_xxx", `${CB}/twilio/recording-callback`);
    expect(out).toEqual({ sid: "RE" + "c".repeat(32) });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.twilio.com/2010-04-01/Accounts/${SID}/Calls/${CALL_SID}/Recordings.json`);
    expect(init.method).toBe("POST");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("RecordingConfigurationId")).toBe("voice_recordingconfiguration_xxx");
    expect(form.get("RecordingStatusCallback")).toBe(`${CB}/twilio/recording-callback`);
  });
});

describe("startCallRecordingResilient", () => {
  const notEligible = () => Promise.reject(new Error("Requested resource is not eligible for recording"));

  it("returns on first try without sleeping", async () => {
    const slept: number[] = [];
    const start = vi.fn().mockResolvedValue({ sid: "REok" });
    const out = await startCallRecordingResilient(start, [3000], (ms) => { slept.push(ms); return Promise.resolve(); });
    expect(out).toEqual({ sid: "REok" });
    expect(start).toHaveBeenCalledTimes(1);
    expect(slept).toEqual([]);
  });

  it("retries not-eligible then returns", async () => {
    const slept: number[] = [];
    const start = vi.fn()
      .mockRejectedValueOnce(new Error("Requested resource is not eligible for recording"))
      .mockRejectedValueOnce(new Error("Requested resource is not eligible for recording"))
      .mockResolvedValue({ sid: "REretry" });
    const out = await startCallRecordingResilient(start, [3000, 8000], (ms) => { slept.push(ms); return Promise.resolve(); });
    expect(out).toEqual({ sid: "REretry" });
    expect(start).toHaveBeenCalledTimes(3);
    expect(slept).toEqual([3000, 8000]);
  });

  it("rethrows non-eligible errors immediately", async () => {
    const slept: number[] = [];
    const start = vi.fn().mockRejectedValue(new Error("Authenticate"));
    await expect(startCallRecordingResilient(start, [3000], (ms) => { slept.push(ms); return Promise.resolve(); }))
      .rejects.toThrow("Authenticate");
    expect(start).toHaveBeenCalledTimes(1);
    expect(slept).toEqual([]);
  });

  it("returns null when the call never becomes eligible", async () => {
    const slept: number[] = [];
    const out = await startCallRecordingResilient(notEligible, [3000, 8000], (ms) => { slept.push(ms); return Promise.resolve(); });
    expect(out).toBeNull();
    expect(slept).toEqual([3000, 8000]);
  });

  it("matches the live Twilio message", () => {
    expect(isNotEligibleError(new Error("Requested resource is not eligible for recording"))).toBe(true);
    expect(isNotEligibleError(new Error("Authenticate"))).toBe(false);
  });
});

describe("submitBatchTranscription", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("POSTs sourceId with the transcription configuration id", async () => {
    const fetchMock = vi.fn().mockResolvedValue(json({ transcription: { id: "voice_transcription_xxx" } }));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const out = await submitBatchTranscription(SID, TOKEN, "voice_transcriptionconfiguration_xxx", "RE" + "d".repeat(32), "+1555", "+1666");
    expect(out).toEqual({ id: "voice_transcription_xxx" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://voice.twilio.com/v3/Transcriptions");
    const body = JSON.parse(String(init.body));
    expect(body.transcriptionConfigurationId).toBe("voice_transcriptionconfiguration_xxx");
    expect(body.sourceId).toBe("RE" + "d".repeat(32));
    // ponytail: physical channel order verified by live control call — 1=customer, 2=agent.
    expect(body.participants).toEqual([
      { audioChannelIndex: 1, type: "CUSTOMER", address: "+1555" },
      { audioChannelIndex: 2, type: "AI_AGENT", address: "+1666" },
    ]);
  });
});
