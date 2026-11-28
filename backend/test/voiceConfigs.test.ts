import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RECORDING_CONFIG_NAME,
  extractTranscriptSegments,
  isCompletedStatus,
  isFailedStatus,
  isTerminalCallStatus,
  isNotEligibleError,
  joinTranscriptSentences,
  resolveMediaFlags,
  ensureRecordingConfig,
  startCallRecording,
  startCallRecordingResilient,
} from "../src/twilio/voiceConfigs.js";

const participants = [{ type: "CUSTOMER" }, { type: "AI_AGENT" }];

const SID = "AC" + "a".repeat(32);
const TOKEN = "0".repeat(32);
const CALL_SID = "CA" + "b".repeat(32);
const CB = "https://backend-callmax-env.up.railway.app";

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status });
}

describe("resolveMediaFlags", () => {
  it("auto-enables record when only transcript is requested", () => {
    const out = resolveMediaFlags({ callRecord: false, callTranscript: true }, { callRecord: false, callTranscript: true });
    expect(out).toEqual({ callRecord: true, callTranscript: true, autoEnabled: ["callRecord"], autoDisabled: [] });
  });

  it("enables record and transcript when both requested", () => {
    const out = resolveMediaFlags({ callRecord: true, callTranscript: true }, { callRecord: true, callTranscript: true });
    expect(out).toEqual({ callRecord: true, callTranscript: true, autoEnabled: [], autoDisabled: [] });
  });

  it("does not enable record when transcript is removed after record was on", () => {
    const out = resolveMediaFlags({ callRecord: true, callTranscript: true }, { callRecord: false, callTranscript: false });
    expect(out).toEqual({ callRecord: false, callTranscript: false, autoEnabled: [], autoDisabled: [] });
  });
});

describe("joinTranscriptSentences", () => {
  it("joins sentences with spaces", () => {
    expect(joinTranscriptSentences({ sentences: [{ text: "Hello" }, { text: "World" }] })).toBe("Hello World");
  });

  it("filters empty strings", () => {
    expect(joinTranscriptSentences({ sentences: [{ text: "" }, { text: "Hello" }] })).toBe("Hello");
  });
});

describe("transcript status casing (Twilio webhook lowercase vs GET uppercase)", () => {
  it("accepts lowercase completed", () => {
    expect(isCompletedStatus("completed")).toBe(true);
  });

  it("accepts uppercase COMPLETED", () => {
    expect(isCompletedStatus("COMPLETED")).toBe(true);
  });

  it("accepts mixed case Completed", () => {
    expect(isCompletedStatus("Completed")).toBe(true);
  });

  it("rejects failed", () => {
    expect(isFailedStatus("failed")).toBe(true);
  });

  it("rejects terminal statuses", () => {
    expect(isTerminalCallStatus("completed")).toBe(true);
    expect(isTerminalCallStatus("failed")).toBe(true);
    expect(isTerminalCallStatus("busy")).toBe(true);
  });
});

describe("extractTranscriptSegments", () => {
  it("extracts segments with speaker and channel from participants", () => {
    expect(extractTranscriptSegments({
      participants: [{ type: "CUSTOMER" }, { type: "AI_AGENT" }],
      sentences: [{ text: "Hello", participantIndex: 0, audioChannelIndex: 1 }],
    })).toEqual([
      { speaker: "customer", channel: 1, text: "Hello", confidence: null, language: null, start: null, end: null },
    ]);
  });

  it("leaves speaker null when participants are missing", () => {
    expect(extractTranscriptSegments({
      sentences: [{ text: "Hello", audioChannelIndex: 2 }],
    })).toEqual([
      { speaker: null, channel: 2, text: "Hello", confidence: null, language: null, start: null, end: null },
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