import { afterEach, describe, expect, it, vi } from "vitest";
import { describeEnvIssues, envSchema } from "../config/env";
import { preflightOllama, selectBackend } from "../services/llm-backend";

const REQUIRED = {
  DATABASE_URL: "postgresql://u:p@localhost:5433/db",
  S3_ENDPOINT: "https://example.r2.cloudflarestorage.com",
  S3_ACCESS_KEY_ID: "id",
  S3_SECRET_ACCESS_KEY: "secret",
  S3_BUCKET: "sermons",
  S3_PUBLIC_URL: "https://sermons.example.com",
};

afterEach(() => vi.unstubAllGlobals());

describe("env LLM settings", () => {
  it("defaults to claude", () => {
    const env = envSchema.parse(REQUIRED);
    expect(env.SERMON_LLM_BACKEND).toBe("claude");
    expect(env.OLLAMA_MODEL).toBe("qwen4");
    expect(env.OLLAMA_THINK).toBe("on");
    expect(env.OLLAMA_URL).toBe("http://localhost:11434");
  });

  it("rejects unknown backends and think values", () => {
    expect(envSchema.safeParse({ ...REQUIRED, SERMON_LLM_BACKEND: "gpt" }).success).toBe(false);
    expect(envSchema.safeParse({ ...REQUIRED, OLLAMA_THINK: "maybe" }).success).toBe(false);
  });});

describe("env automation settings", () => {
  it("has no channel or worked examples by default", () => {
    const env = envSchema.parse(REQUIRED);
    expect(env.YOUTUBE_CHANNEL_ID).toBeUndefined();
    expect(env.SERMON_WORKED_EXAMPLES).toEqual([]);
  });

  it("parses worked example IDs and rejects anything else", () => {
    expect(envSchema.parse({ ...REQUIRED, SERMON_WORKED_EXAMPLES: " 38, 42,31 ,25" }).SERMON_WORKED_EXAMPLES).toEqual([38, 42, 31, 25]);
    expect(envSchema.safeParse({ ...REQUIRED, SERMON_WORKED_EXAMPLES: "38,x" }).success).toBe(false);
    expect(envSchema.safeParse({ ...REQUIRED, SERMON_WORKED_EXAMPLES: "38;42" }).success).toBe(false);
  });
});

describe("selectBackend", () => {
  it("claude: no ask, so analyzeSermon uses claude -p", async () => {
    const b = selectBackend(envSchema.parse(REQUIRED));
    expect(b.ask).toBeUndefined();
    expect(b.description).toMatch(/^claude/);
    const fetchFn = vi.fn();
    vi.stubGlobal("fetch", fetchFn);
    await b.preflight();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("ollama: ask goes to OLLAMA_URL with the model and think flag", async () => {
    const b = selectBackend(
      envSchema.parse({
        ...REQUIRED,
        SERMON_LLM_BACKEND: "ollama",
        OLLAMA_MODEL: "m:1b",
        OLLAMA_THINK: "off",
        OLLAMA_URL: "http://127.0.0.1:9999/",
      })
    );
    expect(b.ask).toBeTypeOf("function");
    expect(b.calls).toEqual([]);
    expect(b.description).toBe("ollama m:1b (think off) at http://127.0.0.1:9999");

    const fetchFn = vi.fn().mockRejectedValue(new Error("stop"));
    vi.stubGlobal("fetch", fetchFn);
    await expect(b.ask!("hi", "s")).rejects.toThrow("stop");
    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toBe("http://127.0.0.1:9999/api/chat");
    const body = JSON.parse(init.body);
    expect(body.model).toBe("m:1b");
    expect(body.think).toBe(false);
  });
});

describe("preflightOllama", () => {
  const tags = (names: string[]) =>
    vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ models: names.map((name) => ({ name })) }) });

  it("passes when the model is pulled", async () => {
    vi.stubGlobal("fetch", tags(["qwen3.8:27b", "other:latest"]));
    await expect(preflightOllama("http://x", "qwen3.8:27b")).resolves.toBeUndefined();
  });

  it("treats a bare name as :latest", async () => {
    vi.stubGlobal("fetch", tags(["other:latest"]));
    await expect(preflightOllama("http://x", "other")).resolves.toBeUndefined();
  });

  it("explains when Ollama is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    await expect(preflightOllama("http://x", "m")).rejects.toThrow(/Ollama not reachable at http:\/\/x.*ECONNREFUSED/);
  });

  it("reports a non-200 response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({}) }));
    await expect(preflightOllama("http://x", "m")).rejects.toThrow("returned HTTP 500");
  });

  it("names the missing model and what is pulled", async () => {
    vi.stubGlobal("fetch", tags(["a:1"]));
    await expect(preflightOllama("http://x", "qwen3.8:27b")).rejects.toThrow(
      /"qwen3.8:27b" is not pulled \(have: a:1\).*ollama pull qwen3.8:27b/
    );
  });
});

describe("env error messages", () => {
  it("says a missing variable is not set, and explains a bad one", () => {
    const { S3_BUCKET: _omit, ...input } = { ...REQUIRED, S3_ENDPOINT: "not a url" };
    const result = envSchema.safeParse(input);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(describeEnvIssues(result.error, input)).toEqual([
      "S3_ENDPOINT: S3_ENDPOINT must be a valid URL",
      "S3_BUCKET: not set",
    ]);
  });
});
