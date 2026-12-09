
export const DEFAULT_OLLAMA_URL = "http://localhost:11434";
export const DEFAULT_NUM_CTX = 64_000;
const OLLAMA_TIMEOUT = 30 * 60_000; // local + thinking can be slow

export interface OllamaOptions {
  model: string;
  /** undefined leaves the model's default; false/true forces it. */
  think?: boolean;
  /** Ask Ollama to constrain output to valid JSON. */
  jsonFormat?: boolean;
  numCtx?: number;
  baseUrl?: string;
}

export interface OllamaCallStats {
  promptTokens: number;
  outputTokens: number;
  seconds: number;
}

interface ChatResponse {
  message?: { content?: string; thinking?: string };
  prompt_eval_count?: number;
  eval_count?: number;
  total_duration?: number;
  done_reason?: string;
  error?: string;
}

/**
 * Returns a `(prompt) => reply` function for analyzeSermon's `claude` option,
 * plus the per-call stats it collected. Create one per sermon.
 */
export function makeOllamaBackend(opts: OllamaOptions): {
  ask: (prompt: string, system: string) => Promise<string>;
  calls: OllamaCallStats[];
} {
  const numCtx = opts.numCtx ?? DEFAULT_NUM_CTX;
  const baseUrl = opts.baseUrl ?? DEFAULT_OLLAMA_URL;
  const calls: OllamaCallStats[] = [];

  async function ask(prompt: string, system: string): Promise<string> {
    const body: Record<string, unknown> = {
      model: opts.model,
      // Streamed: Node's fetch aborts after 5 min without response headers,
      // which a long non-streamed thinking request would hit.
      stream: true,
      messages: [
        { role: "system", content: system },
        { role: "user", content: prompt },
      ],
      options: { num_ctx: numCtx, temperature: 0 },
    };
    if (opts.think !== undefined) body.think = opts.think;
    if (opts.jsonFormat) body.format = "json";

    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(OLLAMA_TIMEOUT),
    });
    if (!res.ok || !res.body) {
      const err = (await res.json().catch(() => ({}))) as ChatResponse;
      throw new Error(`ollama failed (${res.status}): ${err.error ?? "unknown error"}`);
    }
    const data = await readStream(res.body);
    if (data.error) throw new Error(`ollama failed (${res.status}): ${data.error}`);

    const promptTokens = data.prompt_eval_count ?? 0;
    const outputTokens = data.eval_count ?? 0;
    calls.push({
      promptTokens,
      outputTokens,
      seconds: (data.total_duration ?? 0) / 1e9,
    });

    // Ollama silently truncates a prompt that doesn't fit the context window.
    if (promptTokens >= numCtx - 256) {
      throw new Error(
        `prompt used ${promptTokens} tokens of a ${numCtx} context: it was probably truncated`
      );
    }
    if (data.done_reason === "length") {
      throw new Error(`ollama hit its output limit after ${outputTokens} tokens (done_reason=length)`);
    }
    const content = data.message?.content;
    if (typeof content !== "string" || content.trim() === "") {
      throw new Error("ollama returned an empty reply");
    }
    return content;
  }

  return { ask, calls };
}

/** Reads Ollama's NDJSON stream, concatenating content and keeping the final chunk's stats. */
async function readStream(body: ReadableStream<Uint8Array>): Promise<ChatResponse> {
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let last: ChatResponse = {};
  const handle = (line: string) => {
    if (!line.trim()) return;
    const chunk = JSON.parse(line) as ChatResponse;
    if (chunk.error) last = { ...last, error: chunk.error };
    content += chunk.message?.content ?? "";
    if (chunk.done_reason !== undefined || chunk.total_duration !== undefined) {
      last = { ...last, ...chunk };
    }
  };
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(part, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(handle);
  }
  handle(buffer);
  return { ...last, message: { content } };
}
