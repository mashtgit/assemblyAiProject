import { describe, expect, it } from "vitest";
import { buildPublishUpdate, findUnlistedVoice } from "../src/routes/agents.routes.js";

const snapshot = { name: "valentina" };

describe("buildPublishUpdate", () => {
  it("keeps assemblyAgentId untouched when the remote agent was updated in place", () => {
    const data = buildPublishUpdate(snapshot, { id: "live-id", recreated: false });
    expect(data).not.toHaveProperty("assemblyAgentId");
    expect(data.status).toBe("active");
    expect(data.publishedConfig).toMatchObject({ name: "valentina", assemblyAgentId: "live-id" });
  });

  it("persists the new id only when the remote agent was recreated", () => {
    const data = buildPublishUpdate(snapshot, { id: "fresh-id", recreated: true });
    expect(data.assemblyAgentId).toBe("fresh-id");
    expect(data.publishedConfig).toMatchObject({ assemblyAgentId: "fresh-id" });
  });
});

describe("findUnlistedVoice", () => {
  it("returns null when the voice is in a bare array of {voice_id}", () => {
    expect(findUnlistedVoice("anna", [{ voice_id: "anna" }, { voice_id: "jane" }])).toBeNull();
  });

  it("returns the voice when it is missing from the live catalog", () => {
    expect(findUnlistedVoice("alba", { voices: [{ voice_id: "anna" }] })).toBe("alba");
  });

  it("accepts string items and {id}/{name} shapes", () => {
    expect(findUnlistedVoice("jane", ["anna", "jane"])).toBeNull();
    expect(findUnlistedVoice("jane", { data: [{ id: "jane" }] })).toBeNull();
    expect(findUnlistedVoice("jane", [{ name: "jane" }])).toBeNull();
  });

  it("returns null when the catalog is unparseable (fail-open, no false alarms)", () => {
    expect(findUnlistedVoice("alba", null)).toBeNull();
    expect(findUnlistedVoice("alba", {})).toBeNull();
    expect(findUnlistedVoice("alba", "oops")).toBeNull();
  });
});
