import { afterEach, describe, expect, it, vi } from "vitest";
import { makeOllamaBackend } from "../services/ollama";

function mockFetch(body: any, ok = true, status = 200) {
  // Successful replies are streamed as NDJSON: content chunks, then a final stats chunk.
  const { message, ...stats } = body;
  const lines = ok
    ? [{ message: { content: message?.content ?? "" } }, { done: true, done_reason: "stop", ...stats }]
    : [];
  const stream = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(lines.map((l) => JSON.stringify(l)).join("\n") + "\n"));
      c.close();
    },
  });
  const fn = vi.fn().mockResolvedValue({ ok, status, body: stream, json: async () => body });
  vi.stubGlobal("fetch", fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe("makeOllamaBackend", () => {
  it("sends system prompt, context size, temperature and think flag", async () => {
    const fetchFn = mockFetch({
      message: { content: "{}" },
      prompt_eval_count: 20000,
      eval_count: 300,
      total_duration: 5e9,
    });
    const { ask, calls } = makeOllamaBackend({ model: "m", think: false, jsonFormat: true });
    expect(await ask("hello", "be brief")).toBe("{}");

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("http://localhost:11434/api/chat");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("m");
    expect(body.stream).toBe(true);
    expect(body.think).toBe(false);
    expect(body.format).toBe("json");
    expect(body.options).toEqual({ num_ctx: 64000, temperature: 0 });
    expect(body.messages).toEqual([
      { role: "system", content: "be brief" },
      { role: "user", content: "hello" },
    ]);
    expect(calls).toEqual([{ promptTokens: 20000, outputTokens: 300, seconds: 5 }]);
  });

  it("omits think and format when not requested", async () => {
    const fetchFn = mockFetch({ message: { content: "x" }, prompt_eval_count: 1 });
    await makeOllamaBackend({ model: "m" }).ask("p", "s");
    const body = JSON.parse(fetchFn.mock.calls[0][1].body);
    expect(body).not.toHaveProperty("think");
    expect(body).not.toHaveProperty("format");
  });

  it("fails loudly when the prompt fills the context window", async () => {
    mockFetch({ message: { content: "{}" }, prompt_eval_count: 63900 });
    await expect(makeOllamaBackend({ model: "m" }).ask("p", "s")).rejects.toThrow(/truncated/);
  });

  it("surfaces server errors and empty replies", async () => {
    mockFetch({ error: "model not found" }, false, 404);
    await expect(makeOllamaBackend({ model: "m" }).ask("p", "s")).rejects.toThrow(/model not found/);

    mockFetch({ message: { content: "  " }, prompt_eval_count: 1 });
    await expect(makeOllamaBackend({ model: "m" }).ask("p", "s")).rejects.toThrow(/empty/);
  });
});
