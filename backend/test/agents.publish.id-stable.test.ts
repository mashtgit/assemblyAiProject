import { describe, expect, it } from "vitest";
import { buildPublishUpdate } from "../src/routes/agents.routes.js";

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
