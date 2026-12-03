import { describe, expect, it } from "vitest";
import { END_CALL_TOOL } from "../src/voice/shared/tools/index.js";

describe("shared tools", () => {
  it("exports the end_call tool for the cascade LLM", () => {
    expect(END_CALL_TOOL.type).toBe("function");
    expect(END_CALL_TOOL.function.name).toBe("end_call");
    expect(END_CALL_TOOL.function.description).toContain("End the phone call");
  });
});
