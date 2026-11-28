import { describe, expect, it, vi } from "vitest";
import { toTranscriptSegments, transcribeRecording } from "../src/twilio/aaiTranscript.js";

describe("toTranscriptSegments", () => {
  it("maps channel 1 to customer and channel 2 to agent in seconds", () => {
    const out = toTranscriptSegments({
      text: "Hello. Hi.",
      audio_channels: 2,
      utterances: [
        { text: "Hello.", channel: "2", start: 0, end: 1000, confidence: 0.9 },
        { text: "Hi.", channel: "1", start: 1200, end: 2000, confidence: 0.8 },
      ],
    });
    expect(out.text).toBe("Hello. Hi.");
    expect(out.segments).toEqual([
      { speaker: "agent", channel: 2, text: "Hello.", confidence: 0.9, language: null, start: 0, end: 1 },
      { speaker: "customer", channel: 1, text: "Hi.", confidence: 0.8, language: null, start: 1.2, end: 2 },
    ]);
  });

  it("tags script-identifiable languages and leaves Latin null", () => {
    const out = toTranscriptSegments({
      audio_channels: 2,
      utterances: [
        { text: "Я тебя не расслышал.", channel: "1", start: 0, end: 1000 },
        { text: "何歳ですか。", channel: "1", start: 1000, end: 2000 },
        { text: "Dove si trova la città di Minsk?", channel: "1", start: 2000, end: 3000 },
      ],
    });
    expect(out.segments.map((s) => s.language)).toEqual(["ru", "ja", null]);
    expect(out.language).toBe("ru");
  });

  it("leaves speakers null when the recording is mono", () => {
    const out = toTranscriptSegments({
      audio_channels: 1,
      utterances: [{ text: "Hello.", channel: "1", start: 0, end: 1000 }],
    });
    expect(out.segments[0].speaker).toBeNull();
  });

  it("falls back to flat text when utterances are missing", () => {
    const out = toTranscriptSegments({ text: "Hello there." });
    expect(out.segments).toEqual([
      { speaker: null, channel: null, text: "Hello there.", confidence: null, language: null, start: null, end: null },
    ]);
    expect(out.text).toBe("Hello there.");
  });
});

describe("transcribeRecording", () => {
  it("uploads, submits STT 3.7 multichannel, polls, and maps the result", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, init });
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1", status: "queued" }), { status: 200 });
      return new Response(JSON.stringify({
        id: "t1", status: "completed", text: "Hello.", audio_channels: 2,
        utterances: [{ text: "Hello.", channel: "2", start: 0, end: 1000, confidence: 0.9 }],
      }), { status: 200 });
    });
    const out = await transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), contentType: "audio/mpeg",
      fetch: fetchMock as unknown as typeof fetch, sleep: async () => {},
    });
    expect(out.text).toBe("Hello.");
    expect(out.segments[0].speaker).toBe("agent");
    const upload = calls.find((c) => c.url.endsWith("/v2/upload"));
    expect(upload?.init?.headers).toEqual(expect.objectContaining({ authorization: "key" }));
    const submit = calls.find((c) => c.url.endsWith("/v2/transcript") && c.init?.method === "POST");
    const body = JSON.parse(String(submit?.init?.body));
    expect(body.speech_models).toEqual(["assemblyai-stt-3-7"]);
    expect(body.multichannel).toBe(true);
    expect(body.language_detection).toBe(true);
  });

  it("throws on a failed transcript", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1" }), { status: 200 });
      return new Response(JSON.stringify({ status: "error", error: "bad audio" }), { status: 200 });
    });
    await expect(transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), fetch: fetchMock as unknown as typeof fetch, sleep: async () => {},
    })).rejects.toThrow("bad audio");
  });

  it("throws when polling never completes", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith("/v2/upload")) return new Response(JSON.stringify({ upload_url: "https://cdn/upload" }), { status: 200 });
      if (u.endsWith("/v2/transcript")) return new Response(JSON.stringify({ id: "t1" }), { status: 200 });
      return new Response(JSON.stringify({ status: "processing" }), { status: 200 });
    });
    await expect(transcribeRecording({
      apiKey: "key", audio: new ArrayBuffer(8), fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => {}, maxPolls: 2,
    })).rejects.toThrow("did not finish");
  });
});
