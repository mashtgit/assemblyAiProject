import { describe, expect, it } from "vitest";
import { buildMediaStreamTwiml } from "../src/routes/twilioMedia.routes.js";

describe("buildMediaStreamTwiml", () => {
  it("passes call and agent identity as Twilio Stream custom parameters", () => {
    const xml = buildMediaStreamTwiml("wss://example.com/media-stream", "call-1", "agent-1", "signed-token");
    expect(xml).toContain('<Connect><Stream url="wss://example.com/media-stream">');
    expect(xml).toContain('<Parameter name="callId" value="call-1"/>');
    expect(xml).toContain('<Parameter name="agentId" value="agent-1"/>');
    expect(xml).toContain('<Parameter name="token" value="signed-token"/>');
    expect(xml).toContain("</Stream></Connect>");
    expect(xml).not.toContain("?callId=");
  });

  it("escapes XML attribute values", () => {
    const xml = buildMediaStreamTwiml("wss://example.com/a?x=1&y=2", 'call"1', "agent<1", "token&1");
    expect(xml).toContain('url="wss://example.com/a?x=1&amp;y=2"');
    expect(xml).toContain('value="call&quot;1"');
    expect(xml).toContain('value="agent&lt;1"');
    expect(xml).toContain('value="token&amp;1"');
  });
});
