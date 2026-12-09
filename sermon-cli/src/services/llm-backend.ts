import type { Env } from "../config/env";
import { makeOllamaBackend } from "./ollama";
import type { OllamaCallStats } from "./ollama";

type BackendEnv = Pick<Env, "SERMON_LLM_BACKEND" | "OLLAMA_MODEL" | "OLLAMA_THINK" | "OLLAMA_URL">;

export interface LlmBackend {
  /** Passed to analyzeSermon as `claude`; undefined means its default `claude -p`. */
  ask?: (prompt: string, system: string) => Promise<string>;
  /** Per-call stats (ollama only). */
  calls?: OllamaCallStats[];
  description: string;
  /** Throws a clear error if the backend can't serve requests. No-op for claude. */
  preflight: () => Promise<void>;
}

/** Picks the LLM from env. Create one per sermon (stats accumulate per backend). */
export function selectBackend(env: BackendEnv): LlmBackend {
  if (env.SERMON_LLM_BACKEND === "claude") {
    return {
      description: `claude (${process.env.SERMON_ANALYZER_MODEL ?? "default model"})`,
      preflight: async () => {},
    };
  }
  const baseUrl = env.OLLAMA_URL.replace(/\/+$/, "");
  const { ask, calls } = makeOllamaBackend({
    model: env.OLLAMA_MODEL,
    think: env.OLLAMA_THINK === "on",
    baseUrl,
  });
  return {
    ask,
    calls,
    description: `ollama ${env.OLLAMA_MODEL} (think ${env.OLLAMA_THINK}) at ${baseUrl}`,
    preflight: () => preflightOllama(baseUrl, env.OLLAMA_MODEL),
  };
}

const withLatest = (name: string) => (name.includes(":") ? name : `${name}:latest`);

/** Checks Ollama is up and the model is pulled, via GET /api/tags. */
export async function preflightOllama(baseUrl: string, model: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(10_000) });
  } catch (e) {
    throw new Error(
      `Ollama not reachable at ${baseUrl} (${(e as Error).message}). Is Ollama running?`
    );
  }
  if (!res.ok) {
    throw new Error(`Ollama at ${baseUrl} returned HTTP ${res.status} for /api/tags`);
  }
  const data = (await res.json().catch(() => ({}))) as { models?: { name?: string; model?: string }[] };
  const names = (data.models ?? []).map((m) => m.name ?? m.model ?? "").filter(Boolean);
  if (!names.some((n) => withLatest(n) === withLatest(model))) {
    throw new Error(
      `Ollama model "${model}" is not pulled (have: ${names.join(", ") || "none"}). Run: ollama pull ${model}`
    );
  }
}
