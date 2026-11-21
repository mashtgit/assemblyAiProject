import { describe, expect, it } from "vitest";
import { buildMessages } from "../src/voice/llm/messages.js";

describe("buildMessages", () => {
  it("keeps one leading system message and puts the language instruction there", () => {
    const result = buildMessages(
      "You are helpful.",
      [
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Ciao" },
      ],
      "it",
    );
    expect(result[0]).toEqual({
      role: "system",
      content: "You are helpful.\n\nThe caller is speaking Italian. Reply in Italian.",
    });
    expect(result.slice(1)).toEqual([
      { role: "assistant", content: "Hello" },
      { role: "user", content: "Ciao" },
    ]);
    expect(result.slice(1).some((message) => message.role === "system")).toBe(false);
  });

  it("keeps only the latest 20 conversation messages", () => {
    const history = Array.from({ length: 25 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `message-${index}`,
    }));
    const result = buildMessages("prompt", history, "en");
    expect(result).toHaveLength(21);
    expect(result[1].content).toBe("message-5");
    expect(result.at(-1)?.content).toBe("message-24");
  });

  it("caps history near 6000 characters while retaining the newest content", () => {
    const result = buildMessages("prompt", [
      { role: "user", content: "old".repeat(2000) },
      { role: "assistant", content: "new".repeat(2000) },
    ], "en");
    const historyChars = result.slice(1).reduce((total, message) => total + message.content.length, 0);
    expect(historyChars).toBeLessThanOrEqual(6000);
    expect(result.at(-1)?.content.endsWith("new")).toBe(true);
  });
});
