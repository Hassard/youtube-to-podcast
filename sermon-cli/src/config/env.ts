import { z } from "zod";

const envSchema = z.object({
  DATABASE_URL: z
    .string()
    .startsWith("postgresql://", "DATABASE_URL must start with postgresql://"),
  S3_ENDPOINT: z.string().url("S3_ENDPOINT must be a valid URL"),
  S3_REGION: z.string().default("auto"),
  S3_ACCESS_KEY_ID: z.string().min(1, "S3_ACCESS_KEY_ID is required"),
  S3_SECRET_ACCESS_KEY: z.string().min(1, "S3_SECRET_ACCESS_KEY is required"),
  S3_BUCKET: z.string().min(1, "S3_BUCKET is required"),
  S3_PUBLIC_URL: z.string().url("S3_PUBLIC_URL must be a valid URL"),
  OP3_ENABLED: z.enum(["true", "false"]).default("false"),

  // Sunday automation (`sermon-cli auto`). YOUTUBE_CHANNEL_ID is required by
  // `auto` only; without the HA_* variables notifications go to the console.
  // CLAUDE_CODE_OAUTH_TOKEN is read by the `claude` CLI itself (from
  // `claude setup-token`); locally your normal Claude login is used instead.
  YOUTUBE_CHANNEL_ID: z.string().min(1).optional(),
  HA_URL: z.string().url("HA_URL must be a valid URL").optional(),
  HA_TOKEN: z.string().min(1).optional(),
  HA_NOTIFY_SERVICE: z.string().min(1).optional(),
  CLAUDE_CODE_OAUTH_TOKEN: z.string().min(1).optional(),
  /**
   * IDs of past sermons whose cuts are shown to the LLM as worked examples,
   * comma-separated (e.g. "38,42,31,25"). Empty: no worked examples.
   */
  SERMON_WORKED_EXAMPLES: z
    .string()
    .default("")
    .refine((v) => /^\s*(\d+\s*(,\s*\d+\s*)*)?$/.test(v), "SERMON_WORKED_EXAMPLES must be comma-separated sermon IDs")
    .transform((v) => v.split(",").map((s) => s.trim()).filter(Boolean).map(Number)),
  /** JSON file of expected segments that override published ones in `auto eval`. */
  SERMON_EVAL_CORRECTIONS: z.string().min(1).optional(),
  /** Where `auto` caches captions for the worked examples. */
  SERMON_CACHE_DIR: z.string().min(1).optional(),

  // Which LLM `auto` (and by default `auto eval`) uses. "claude" runs
  // `claude -p`; "ollama" uses a local model. Revert by setting it to claude.
  SERMON_LLM_BACKEND: z.enum(["claude", "ollama"]).default("claude"),
  OLLAMA_MODEL: z.string().min(1).default("qwen4"),
  OLLAMA_THINK: z.enum(["on", "off"]).default("on"),
  OLLAMA_URL: z.string().url("OLLAMA_URL must be a valid URL").default("http://localhost:11434"),
});

export { envSchema };
export type Env = z.infer<typeof envSchema>;

let cachedEnv: Env | null = null;

/** One line per problem, saying "not set" for a missing variable. */
export function describeEnvIssues(error: z.ZodError, input: Record<string, string | undefined>): string[] {
  return error.issues.map((issue) => {
    const key = issue.path.join(".");
    return `${key}: ${input[key] === undefined ? "not set" : issue.message}`;
  });
}

export function validateEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const missing = describeEnvIssues(result.error, process.env)
      .map((line) => `  - ${line}`)
      .join("\n");
    console.error(`\nEnvironment validation failed:\n${missing}\n`);
    console.error("Copy .env.example to .env and fill in the values.\n");
    process.exit(1);
  }

  cachedEnv = result.data;
  return cachedEnv;
}

export function getEnv(): Env {
  if (!cachedEnv) {
    throw new Error("Environment not validated. Call validateEnv() first.");
  }
  return cachedEnv;
}
