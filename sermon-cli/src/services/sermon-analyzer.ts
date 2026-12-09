import os from "os";
import { z } from "zod";
import type { PrismaClient } from "@prisma/client";
import { runCommand, CommandError } from "../utils/run-command";
import { segmentsSchema, parseTime, formatTime } from "../utils/validation";
import type { Segment } from "../utils/validation";
import { getTranscript, formatTranscript } from "./youtube";
import type { TranscriptLine } from "./youtube";

const EXCERPT_WINDOW_SECONDS = 60;
const CLAUDE_TIMEOUT = 10 * 60_000;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface StyleExample {
  title: string;
  speaker: string;
  series: string;
  passage: string;
  summary: string;
}

export interface WorkedExample {
  title: string;
  segments: Segment[];
  /** One excerpt per cut point, with a marker line at the cut. */
  excerpts: string[];
}

export interface AnalyzerContext {
  /** The church's name, as stored in the database. */
  church: string;
  video: { title: string; description: string; durationSeconds: number };
  transcript: TranscriptLine[];
  speakers: string[];
  series: string[];
  styleExamples: StyleExample[];
  workedExamples: WorkedExample[];
}

const timeString = z.string().regex(/^\d{2}:\d{2}:\d{2}$/, "Must be HH:MM:SS");

export const analysisSchema = z.object({
  segments: z.array(z.object({ start: timeString, end: timeString })).min(1),
  passage: z.string().min(1).max(100),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(2000),
  speaker: z.string().min(1).max(200),
  series: z.string().min(1).max(200),
  confidence: z.enum(["high", "medium", "low"]),
  notes: z.string().default(""),
});

export type Analysis = z.infer<typeof analysisSchema>;

export type ParseResult =
  | { ok: true; value: Analysis }
  | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Reply parsing and validation
// ---------------------------------------------------------------------------

/** Pulls the JSON object out of a reply that may be wrapped in prose or fences. */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new Error("Reply did not contain a JSON object");
  }
  return JSON.parse(text.slice(start, end + 1));
}

export function parseAnalysis(
  text: string,
  opts: { durationSeconds: number; speakers: string[]; series: string[] }
): ParseResult {
  let raw: unknown;
  try {
    raw = extractJson(text);
  } catch (e) {
    return { ok: false, error: `Invalid JSON: ${(e as Error).message}` };
  }

  const parsed = analysisSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, error: formatZodError(parsed.error) };
  }
  const value = parsed.data;

  const segs = segmentsSchema.safeParse(value.segments);
  if (!segs.success) {
    return { ok: false, error: `segments: ${formatZodError(segs.error)}` };
  }

  for (let i = 0; i < value.segments.length; i++) {
    const seg = value.segments[i];
    if (parseTime(seg.end) > opts.durationSeconds) {
      return {
        ok: false,
        error: `segments[${i}].end ${seg.end} is after the end of the video (${formatTime(opts.durationSeconds)})`,
      };
    }
    if (i > 0 && parseTime(seg.start) < parseTime(value.segments[i - 1].end)) {
      return {
        ok: false,
        error: `segments[${i}] starts before segments[${i - 1}] ends; segments must be in order and not overlap`,
      };
    }
  }

  if (!isKnownOrNew(value.speaker, opts.speakers)) {
    return {
      ok: false,
      error: `speaker "${value.speaker}" is not an existing speaker; use an exact name from the list or "new:<name>"`,
    };
  }
  if (!isKnownOrNew(value.series, opts.series)) {
    return {
      ok: false,
      error: `series "${value.series}" is not an existing series; use an exact name from the list or "new:<name>"`,
    };
  }

  return { ok: true, value };
}

function isKnownOrNew(name: string, known: string[]): boolean {
  return known.includes(name) || /^new:\s*\S/.test(name);
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
    .join("; ");
}

// ---------------------------------------------------------------------------
// Prompt
// ---------------------------------------------------------------------------

export function systemPrompt(church: string): string {
  return (
    `You prepare podcast episodes from recordings of Sunday services at ${church}. ` +
    "You read auto-generated YouTube captions and decide which parts of the service " +
    "go into the podcast. You reply with a single JSON object and nothing else."
  );
}

/** Asks the LLM: the user prompt and the system prompt in, its reply out. */
export type AskLlm = (prompt: string, system: string) => Promise<string>;

const CUTTING_RULES = `## Cutting rules

The podcast episode is the Bible reading followed by the sermon. Everything else is cut.

- Usually there are exactly two segments: (1) the Bible reading, (2) the sermon. Occasionally a service has more (e.g. two readings at different points, or a sermon split by a hymn) — then return one segment per part, in order.
- All-age services sometimes split the sermon into two (or more) talks, each often with its own reading. Include EVERY talk and its reading — these are the sermon, not a children's talk.
- Mission and team reports (e.g. a returning mission team, a visiting missionary or a mission agency update) are INCLUDED — give them their own segment, in order.
- If two parts you are keeping are separated by less than about a minute of other speech (a joke, a brief aside, a thank-you, "let's pray"), keep them as ONE continuous segment rather than cutting the gap out. Only split where something you are leaving out (a hymn, notices, the offering, a children's talk) comes between them.
- The reading segment STARTS at the announcement of the reading (e.g. "We're going to read from God's word…", "Bibles at the ready…", "Our reading this morning is from…"), not at the first verse. It ENDS just after the reading closes (e.g. "…This is the word of the Lord", "Amen", or the last verse if there is no closing formula).
- The sermon segment STARTS where the preacher begins the sermon (often a short prayer before preaching, or "Let's turn to…"). It ENDS just AFTER the closing prayer that follows the sermon (include the prayer and its "Amen") and BEFORE the announcement of the final hymn ("Let's stand and sing…", "Our closing hymn is…").
- Leave out: hymns and songs, the children's talk (a short talk to the children in an otherwise normal service), notices/announcements, the offering, the prayer of intercession, the benediction.
- Caption timestamps mark when a caption line starts. Put a START cut about 1 second before the first words of the part, and an END cut about 1–2 seconds after its last words.
- "Heat." / "[Music]" captions are music, not speech.`;

const OUTPUT_SPEC = `## Reply format

Reply with ONLY this JSON object (no markdown fences, no commentary):

{
  "segments": [{ "start": "HH:MM:SS", "end": "HH:MM:SS" }, ...],
  "passage": "Book C:V-V (the main sermon text, e.g. \\"Ephesians 3:8-13\\")",
  "title": "episode title",
  "summary": "episode description, 1–3 sentences, in the style of the examples",
  "speaker": "exact name from the speaker list, or \\"new:<Full Name>\\"",
  "series": "exact name from the series list, or \\"new:<Series Name>\\"",
  "confidence": "high" | "medium" | "low",
  "notes": "anything the reviewer should check (unclear boundaries, guessed names, unusual service structure); empty string if none"
}

- Times are positions in the video, zero-padded HH:MM:SS, segments in order and not overlapping.
- confidence is about the CUT POINTS ONLY — how sure you are that each start and end is within ~15 seconds of the right place:
  - "high": every boundary is clearly marked in the captions (an explicit reading announcement, a clear end to the reading, a clear end to the sermon or its closing prayer before the hymn announcement).
  - "medium": at least one boundary is ambiguous enough that it could reasonably be 15–60 seconds off.
  - "low": you are unsure which part is the reading or the sermon, the number of segments is uncertain, or the captions are too poor to place a boundary within a minute.
  Doubts about the speaker, series, passage or title do NOT lower confidence — put them in notes instead.
- passage: the main sermon text, written like "Ephesians 3:8-13". If the whole chapter is read, give just the chapter ("Psalm 126", "Joshua 24"), not its verse range.
- The speaker is usually named in the video description ("led by Rev Jane Smith") — drop titles like "Rev"/"Dr" and match the list. If a guest preaches, the description may name only the minister leading the service; listen for who preaches.
- Pick the series from the sermon's content and recent sermons; if it is clearly a one-off by a visiting preacher, "Guest Speaker" is usually right.`;

export function buildPrompt(ctx: AnalyzerContext): string {
  const parts: string[] = [];

  parts.push(CUTTING_RULES);

  if (ctx.workedExamples.length > 0) {
    parts.push(
      "## Worked examples\n\n" +
        "These are real cuts from past services. Each excerpt is the captions from about a minute either side of a cut point, with the cut marked `>>> CUT`. Match where these cuts fall relative to the speech."
    );
    for (const ex of ctx.workedExamples) {
      const segs = ex.segments.map((s) => `${s.start}-${s.end}`).join(", ");
      parts.push(`### "${ex.title}" — segments: ${segs}\n\n${ex.excerpts.join("\n\n")}`);
    }
  }

  parts.push(
    "## Existing speakers\n\n" + ctx.speakers.map((s) => `- ${s}`).join("\n")
  );
  parts.push("## Existing series\n\n" + ctx.series.map((s) => `- ${s}`).join("\n"));

  if (ctx.styleExamples.length > 0) {
    parts.push(
      "## Recent episodes (match this title and description style)\n\n" +
        ctx.styleExamples
          .map(
            (e) =>
              `- Title: ${e.title}\n  Speaker: ${e.speaker}\n  Series: ${e.series}\n  Passage: ${e.passage}\n  Description: ${e.summary}`
          )
          .join("\n")
    );
  }

  parts.push(OUTPUT_SPEC);

  parts.push(
    "## This service\n\n" +
      `Video title: ${ctx.video.title}\n` +
      `Video length: ${formatTime(ctx.video.durationSeconds)}\n` +
      `Video description:\n${ctx.video.description}\n\n` +
      "Captions:\n" +
      formatTranscript(ctx.transcript)
  );

  return parts.join("\n\n");
}

/** Caption excerpt around a cut point, with a marker line inserted at the cut. */
export function excerptAround(
  transcript: TranscriptLine[],
  cutSeconds: number,
  label: string,
  window = EXCERPT_WINDOW_SECONDS
): string {
  const lines = transcript.filter(
    (l) => l.seconds >= cutSeconds - window && l.seconds <= cutSeconds + window
  );
  const marker = `>>> CUT ${formatTime(cutSeconds)} — ${label}`;
  const out: string[] = [];
  let inserted = false;
  for (const l of lines) {
    if (!inserted && l.seconds >= cutSeconds) {
      out.push(marker);
      inserted = true;
    }
    out.push(`[${formatTime(l.seconds)}] ${l.text}`);
  }
  if (!inserted) out.push(marker);
  return out.join("\n");
}

// ---------------------------------------------------------------------------
// DB-backed context
// ---------------------------------------------------------------------------

/**
 * Loads past sermons (by ID, from SERMON_WORKED_EXAMPLES) as worked examples
 * for the prompt. Pick a few typical services whose videos have captions;
 * `auto eval` leaves them out so it never grades the LLM on its own examples.
 */
export async function loadWorkedExamples(
  db: PrismaClient,
  ids: number[],
  opts: { cacheDir?: string } = {}
): Promise<WorkedExample[]> {
  if (ids.length === 0) return [];
  const sermons = await db.sermon.findMany({
    where: { id: { in: ids } },
    orderBy: { date: "asc" },
  });

  const examples: WorkedExample[] = [];
  for (const s of sermons) {
    if (!s.youtube_url || !s.segments) continue;
    const segments = s.segments as Segment[];
    let transcript: TranscriptLine[];
    try {
      transcript = await getTranscript(s.youtube_url, opts);
    } catch (e) {
      // A missing example weakens the prompt but shouldn't block a Sunday run.
      console.warn(`Skipping worked example #${s.id}: ${(e as Error).message}`);
      continue;
    }
    const excerpts: string[] = [];
    segments.forEach((seg, i) => {
      const n = `segment ${i + 1} of ${segments.length}`;
      excerpts.push(excerptAround(transcript, parseTime(seg.start), `${n} STARTS here`));
      excerpts.push(excerptAround(transcript, parseTime(seg.end), `${n} ENDS here`));
    });
    examples.push({ title: s.title, segments, excerpts });
  }
  return examples;
}

export async function loadStyleExamples(
  db: PrismaClient,
  opts: { before?: Date; limit?: number } = {}
): Promise<StyleExample[]> {
  const sermons = await db.sermon.findMany({
    where: {
      published_at: { not: null },
      ...(opts.before ? { date: { lt: opts.before } } : {}),
    },
    include: { speaker: true, series: true },
    orderBy: { date: "desc" },
    take: opts.limit ?? 5,
  });
  return sermons.map((s) => ({
    title: s.title,
    speaker: s.speaker.name,
    series: s.series.name,
    passage: s.reference,
    summary: s.summary,
  }));
}

export async function loadChurchName(db: PrismaClient): Promise<string> {
  const church = await db.church.findFirst();
  if (!church) throw new Error("No church found in database. Run `feed setup` first.");
  return church.name;
}

export async function loadNames(
  db: PrismaClient
): Promise<{ speakers: string[]; series: string[] }> {
  const [speakers, series] = await Promise.all([
    db.speaker.findMany({ where: { enabled: true }, orderBy: { name: "asc" } }),
    db.series.findMany({ where: { enabled: true }, orderBy: { name: "asc" } }),
  ]);
  return { speakers: speakers.map((s) => s.name), series: series.map((s) => s.name) };
}

// ---------------------------------------------------------------------------
// Claude invocation
// ---------------------------------------------------------------------------

/**
 * Runs `claude -p` headlessly with no tools, MCP servers, settings or slash
 * commands. Auth comes from CLAUDE_CODE_OAUTH_TOKEN (container) or the local
 * login (Mac). Runs in the temp dir so no project CLAUDE.md is picked up.
 */
export async function runClaude(prompt: string, system: string): Promise<string> {
  const args = [
    "-p",
    "--output-format",
    "json",
    "--tools",
    "",
    "--strict-mcp-config",
    "--setting-sources",
    "",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--system-prompt",
    system,
  ];
  if (process.env.SERMON_ANALYZER_MODEL) {
    args.push("--model", process.env.SERMON_ANALYZER_MODEL);
  }

  let stdout: string;
  try {
    ({ stdout } = await runCommand("claude", {
      args,
      input: prompt,
      cwd: os.tmpdir(),
      timeout: CLAUDE_TIMEOUT,
    }));
  } catch (e) {
    // claude exits non-zero on errors but still prints its JSON envelope;
    // surface its message ("Not logged in · Please run /login") instead.
    const message = e instanceof CommandError ? envelopeError(e.stdout) : null;
    throw message ? new Error(message) : e;
  }
  return parseClaudeEnvelope(stdout);
}

interface ClaudeEnvelope {
  is_error?: boolean;
  result?: string;
  terminal_reason?: string;
}

function envelopeError(stdout: string): string | null {
  try {
    const env = JSON.parse(stdout) as ClaudeEnvelope;
    return `claude failed (${env.terminal_reason ?? "error"}): ${String(env.result ?? "").slice(0, 500)}`;
  } catch {
    return null;
  }
}

export function parseClaudeEnvelope(stdout: string): string {
  let envelope: ClaudeEnvelope;
  try {
    envelope = JSON.parse(stdout);
  } catch {
    throw new Error(`claude returned non-JSON output: ${stdout.slice(0, 500)}`);
  }
  if (envelope.is_error || typeof envelope.result !== "string") {
    throw new Error(envelopeError(stdout)!);
  }
  return envelope.result;
}

export interface AnalyzeResult {
  analysis: Analysis;
  attempts: number;
}

/**
 * Asks Claude for the analysis, validates it, and on an invalid reply asks
 * once more with the validation error. Throws if the second reply is invalid.
 */
export const MERGE_GAP_SECONDS = 60;

/**
 * Joins consecutive segments separated by less than `maxGap` seconds: a short
 * aside between the reading and the sermon stays in, as one segment.
 * Expects ordered, non-overlapping segments (as parseAnalysis guarantees).
 */
export function mergeCloseSegments(segments: Segment[], maxGap = MERGE_GAP_SECONDS): Segment[] {
  const out: Segment[] = [];
  for (const seg of segments) {
    const prev = out[out.length - 1];
    if (prev && parseTime(seg.start) - parseTime(prev.end) < maxGap) {
      prev.end = seg.end;
    } else {
      out.push({ ...seg });
    }
  }
  return out;
}

export async function analyzeSermon(
  ctx: AnalyzerContext,
  opts: { claude?: AskLlm } = {}
): Promise<AnalyzeResult> {
  const ask = opts.claude ?? runClaude;
  const system = systemPrompt(ctx.church);
  const validation = {
    durationSeconds: ctx.video.durationSeconds,
    speakers: ctx.speakers,
    series: ctx.series,
  };
  const prompt = buildPrompt(ctx);

  const first = await ask(prompt, system);
  const r1 = parseAnalysis(first, validation);
  if (r1.ok) return { analysis: withMergedSegments(r1.value), attempts: 1 };

  const retryPrompt =
    `${prompt}\n\n## Correction\n\nYour previous reply was:\n\n${first}\n\n` +
    `It was rejected: ${r1.error}\n\nReply again with the corrected JSON object only.`;
  const second = await ask(retryPrompt, system);
  const r2 = parseAnalysis(second, validation);
  if (r2.ok) return { analysis: withMergedSegments(r2.value), attempts: 2 };

  throw new Error(`Claude's reply was invalid after a retry: ${r2.error}`);
}

function withMergedSegments(a: Analysis): Analysis {
  return { ...a, segments: mergeCloseSegments(a.segments) };
}
