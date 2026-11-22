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

  it("injects exactly one Reply-in instruction", () => {
    const result = buildMessages("Always respond in the caller's language.", [], "ru");
    expect(result[0].content.match(/Reply in Russian\./g)).toHaveLength(1);
  });

  it("keeps all 25 turns within the new cap", () => {
    const history = Array.from({ length: 25 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `message-${index}`,
    }));
    const result = buildMessages("prompt", history, "en");
    expect(result).toHaveLength(26);
    expect(result[1].content).toBe("message-0");
    expect(result.at(-1)?.content).toBe("message-24");
  });

  it("keeps at most 30 conversation messages, dropping the oldest", () => {
    const history = Array.from({ length: 35 }, (_, index) => ({
      role: index % 2 ? "assistant" as const : "user" as const,
      content: `message-${index}`,
    }));
    const result = buildMessages("prompt", history, "en");
    expect(result).toHaveLength(31);
    expect(result[1].content).toBe("message-5");
    expect(result.at(-1)?.content).toBe("message-34");
  });

  it("drops oldest content first when over 8000 chars", () => {
    const result = buildMessages("prompt", [
      { role: "user", content: "old".repeat(2000) },
      { role: "assistant", content: "new".repeat(1000) },
    ], "en");
    const historyChars = result.slice(1).reduce((total, message) => total + message.content.length, 0);
    expect(historyChars).toBeLessThanOrEqual(8000);
    expect(result[1].content).toHaveLength(5000);
    expect(result[2].content).toBe("new".repeat(1000));
  });
});
