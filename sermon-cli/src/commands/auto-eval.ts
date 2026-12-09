import fs from "fs";
import path from "path";
import { Command } from "commander";
import chalk from "chalk";
import { Prisma } from "@prisma/client";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { getTranscript, getVideoInfo } from "../services/youtube";
import {
  analyzeSermon,
  loadChurchName,
  loadNames,
  loadStyleExamples,
  loadWorkedExamples,
} from "../services/sermon-analyzer";
import type { Analysis } from "../services/sermon-analyzer";
import {
  FAR_SECONDS,
  NEAR_SECONDS,
  normalizePassage,
  scoreSegments,
  summarize,
} from "../services/eval-scoring";
import type { EvalRow, SegmentScore } from "../services/eval-scoring";
import type { Segment } from "../utils/validation";
import { loadEvalCorrections } from "../services/eval-corrections";
import { makeOllamaBackend } from "../services/ollama";
import type { OllamaCallStats } from "../services/ollama";
import { preflightOllama } from "../services/llm-backend";

const DEFAULT_CACHE_DIR = path.resolve(__dirname, "../../.eval-cache");

interface EvalResult {
  id: number;
  title: string;
  date: string;
  url: string;
  actual: { segments: Segment[]; speaker: string; series: string; passage: string };
  analysis?: Analysis;
  attempts?: number;
  score?: SegmentScore;
  /** Set when the eval corrections file overrides the published segments. */
  correction?: { reason: string; publishedSegments: Segment[]; publishedScore?: SegmentScore };
  error?: string;
  seconds: number;
  /** Per-call token/time stats; only collected for the ollama backend. */
  llmCalls?: OllamaCallStats[];
}

async function mapPool<T, R>(items: T[], size: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

function fmtErr(seconds: number): string {
  const sign = seconds > 0 ? "+" : seconds < 0 ? "−" : " ";
  const text = `${sign}${Math.abs(seconds)}s`;
  const abs = Math.abs(seconds);
  if (abs <= NEAR_SECONDS) return chalk.green(text);
  if (abs <= FAR_SECONDS) return chalk.yellow(text);
  return chalk.red(text);
}

function pct(n: number, d: number): string {
  return d === 0 ? "—" : `${Math.round((n / d) * 100)}%`;
}

function printResult(r: EvalResult): void {
  console.log(chalk.bold(`\n#${r.id}  ${r.date}  ${r.title}`) + chalk.gray(`  ${r.url}`));
  if (r.error || !r.analysis || !r.score) {
    console.log(chalk.red(`  FAILED: ${r.error}`));
    return;
  }
  const a = r.analysis;
  const s = r.score;
  if (r.correction) {
    console.log(chalk.cyan(`  scored against corrected segments: ${r.correction.reason}`));
  }
  const countNote = s.countMatches
    ? chalk.green(`${s.suggestedCount} segments ✓`)
    : chalk.red(`${s.suggestedCount} segments (expected ${s.actualCount}) ✗`);
  console.log(
    `  ${countNote}   confidence: ${a.confidence}   attempts: ${r.attempts}   ${Math.round(r.seconds)}s`
  );

  console.log(chalk.gray("  seg  cut     actual    suggested  error"));
  for (const c of s.cuts) {
    console.log(
      `  ${String(c.segment).padEnd(3)}  ${c.kind.padEnd(5)}   ${c.actual}  ${c.suggested}   ${fmtErr(c.errorSeconds)}`
    );
  }

  const tick = (ok: boolean) => (ok ? chalk.green("✓") : chalk.red("✗"));
  console.log(`  speaker  ${tick(a.speaker === r.actual.speaker)} ${a.speaker}${a.speaker === r.actual.speaker ? "" : chalk.gray(` (actual: ${r.actual.speaker})`)}`);
  console.log(`  series   ${tick(a.series === r.actual.series)} ${a.series}${a.series === r.actual.series ? "" : chalk.gray(` (actual: ${r.actual.series})`)}`);
  const passageOk = normalizePassage(a.passage) === normalizePassage(r.actual.passage);
  console.log(`  passage  ${tick(passageOk)} ${a.passage}${passageOk ? "" : chalk.gray(` (actual: ${r.actual.passage})`)}`);
  console.log(`  title    ${a.title}`);
  if (a.notes) console.log(chalk.gray(`  notes    ${a.notes}`));
}

export const evalCommand = new Command("eval")
  .description("Score the analyzer's suggested segments against past sermons (read-only)")
  .option("--limit <n>", "Only evaluate the N most recent sermons", (v) => parseInt(v, 10))
  .option("--ids <ids>", "Comma-separated sermon IDs to evaluate")
  .option("--concurrency <n>", "Parallel Claude calls", (v) => parseInt(v, 10), 2)
  .option("--cache-dir <dir>", "Caption/info cache directory", DEFAULT_CACHE_DIR)
  .option("--backend <name>", "LLM backend: claude or ollama (default: SERMON_LLM_BACKEND)")
  .option("--model <name>", "Model name, ollama only (default: OLLAMA_MODEL)")
  .option("--think <on|off>", "Thinking mode, ollama only (default: OLLAMA_THINK)")
  .option("--json-format", "Constrain ollama output to JSON (ollama only)")
  .option("--label <name>", "Name for the results file, e.g. qwen-nothink")
  .action(async (opts) => {
    const env = validateEnv();
    // Flags override the same env vars `auto` uses.
    opts.backend ??= env.SERMON_LLM_BACKEND;
    opts.model ??= env.OLLAMA_MODEL;
    opts.think ??= env.OLLAMA_THINK;
    const db = getDb();
    const cacheDir: string = opts.cacheDir;
    if (opts.backend !== "claude" && opts.backend !== "ollama") {
      throw new Error(`--backend must be claude or ollama, got "${opts.backend}"`);
    }
    if (opts.think !== undefined && opts.think !== "on" && opts.think !== "off") {
      throw new Error(`--think must be on or off, got "${opts.think}"`);
    }
    const useOllama = opts.backend === "ollama";
    // A local model serves one request at a time; extra workers only queue.
    const concurrency: number = useOllama ? 1 : opts.concurrency;
    if (useOllama) await preflightOllama(env.OLLAMA_URL.replace(/\/+$/, ""), opts.model);

    try {
      const workedExampleIds = env.SERMON_WORKED_EXAMPLES;
      const corrections = loadEvalCorrections(env.SERMON_EVAL_CORRECTIONS);
      const ids: number[] | undefined = opts.ids
        ? String(opts.ids).split(",").map((s) => parseInt(s.trim(), 10))
        : undefined;

      const candidates = await db.sermon.findMany({
        where: {
          youtube_url: { not: null },
          segments: { not: Prisma.DbNull },
          id: ids ? { in: ids } : { notIn: workedExampleIds },
        },
        include: { speaker: true, series: true },
        orderBy: { date: "desc" },
      });
      if (candidates.length === 0) {
        throw new Error("No sermons with youtube_url and segments to evaluate");
      }
      const leaked = candidates.filter((s) => workedExampleIds.includes(s.id));
      if (leaked.length) {
        console.log(chalk.yellow(`Warning: #${leaked.map((s) => s.id).join(", #")} are worked examples — their scores are not meaningful.`));
      }

      // Some older streams never got auto-captions; they can't be scored.
      // --limit counts only sermons that can be.
      process.stdout.write("Checking captions... ");
      const sermons: typeof candidates = [];
      const skipped: typeof candidates = [];
      for (const s of candidates) {
        if (opts.limit && sermons.length >= opts.limit) break;
        const info = await getVideoInfo(s.youtube_url!, { cacheDir });
        (info.hasCaptions ? sermons : skipped).push(s);
      }
      console.log(`${sermons.length} with captions${skipped.length ? `, skipped ${skipped.length} without (#${skipped.map((s) => s.id).join(", #")})` : ""}`);
      if (sermons.length === 0) {
        throw new Error("None of the selected sermons have captions");
      }

      console.log(chalk.bold(`Evaluating ${sermons.length} sermons (${useOllama ? `ollama ${opts.model}, think ${opts.think ?? "default"}` : "claude"}, concurrency ${concurrency})`));
      console.log(chalk.gray(`Cache: ${cacheDir}`));

      process.stdout.write("Loading worked examples... ");
      const [church, names, workedExamples] = await Promise.all([
        loadChurchName(db),
        loadNames(db),
        loadWorkedExamples(db, workedExampleIds, { cacheDir }),
      ]);
      console.log(`${workedExamples.length} loaded`);

      let done = 0;
      const results = await mapPool(sermons, concurrency, async (s): Promise<EvalResult> => {
        const started = Date.now();
        let llmCalls: OllamaCallStats[] | undefined;
        const base = {
          id: s.id,
          title: s.title,
          date: s.date.toISOString().slice(0, 10),
          url: s.youtube_url!,
          actual: {
            segments: corrections[s.id]?.segments ?? (s.segments as Segment[]),
            speaker: s.speaker.name,
            series: s.series.name,
            passage: s.reference,
          },
        };
        try {
          const [info, transcript, styleExamples] = await Promise.all([
            getVideoInfo(s.youtube_url!, { cacheDir }),
            getTranscript(s.youtube_url!, { cacheDir }),
            loadStyleExamples(db, { before: s.date }),
          ]);
          const ollama = useOllama
            ? makeOllamaBackend({
                model: opts.model,
                think: opts.think === "on",
                jsonFormat: !!opts.jsonFormat,
                baseUrl: env.OLLAMA_URL.replace(/\/+$/, ""),
              })
            : undefined;
          llmCalls = ollama?.calls;
          const { analysis, attempts } = await analyzeSermon({
            church,
            video: {
              title: info.title,
              description: info.description,
              durationSeconds: info.durationSeconds,
            },
            transcript,
            speakers: names.speakers,
            series: names.series,
            styleExamples,
            workedExamples,
          }, ollama ? { claude: ollama.ask } : {});
          const result: EvalResult = {
            ...base,
            analysis,
            attempts,
            score: scoreSegments(base.actual.segments, analysis.segments),
            correction: corrections[s.id] && {
              reason: corrections[s.id].reason,
              publishedSegments: s.segments as Segment[],
              publishedScore: scoreSegments(s.segments as Segment[], analysis.segments),
            },
            seconds: (Date.now() - started) / 1000,
            llmCalls,
          };
          done++;
          console.log(chalk.gray(`  [${done}/${sermons.length}] #${s.id} done (${Math.round(result.seconds)}s)`));
          return result;
        } catch (e) {
          done++;
          console.log(chalk.red(`  [${done}/${sermons.length}] #${s.id} failed`));
          return { ...base, error: (e as Error).message, seconds: (Date.now() - started) / 1000, llmCalls };
        }
      });

      for (const r of results) printResult(r);

      const scored: EvalRow[] = results
        .filter((r) => r.score && r.analysis)
        .map((r) => ({ id: r.id, title: r.title, score: r.score!, confidence: r.analysis!.confidence }));
      const sum = summarize(scored);
      const failed = results.length - scored.length;
      const scoredResults = results.filter((r) => r.analysis);

      console.log(chalk.bold("\n=== Summary ==="));
      console.log(`  Sermons scored:        ${sum.sermons}${failed ? chalk.red(`  (${failed} failed)`) : ""}`);
      console.log(`  Segment count right:   ${sum.countMatches}/${sum.sermons}`);
      const nearPct = pct(sum.withinNear, sum.totalCuts);
      console.log(`  Cuts within ±${NEAR_SECONDS}s:     ${sum.withinNear}/${sum.totalCuts}  ${sum.withinNear / (sum.totalCuts || 1) >= 0.9 ? chalk.green(nearPct) : chalk.red(nearPct)}  (target ≥90%)`);
      console.log(`  Cuts within ±${FAR_SECONDS}s:     ${sum.withinFar}/${sum.totalCuts}  ${pct(sum.withinFar, sum.totalCuts)}`);
      const corrected = results.filter((r) => r.correction && r.analysis);
      if (corrected.length) {
        const raw = summarize(
          results
            .filter((r) => r.score && r.analysis)
            .map((r) => ({ id: r.id, title: r.title, score: r.correction?.publishedScore ?? r.score!, confidence: r.analysis!.confidence }))
        );
        console.log(chalk.gray(`  Against published cuts (no corrections for #${corrected.map((r) => r.id).join(", #")}): ±${NEAR_SECONDS}s ${raw.withinNear}/${raw.totalCuts} ${pct(raw.withinNear, raw.totalCuts)}, ±${FAR_SECONDS}s ${pct(raw.withinFar, raw.totalCuts)}`));
      }
      console.log(`  Speaker right:         ${scoredResults.filter((r) => r.analysis!.speaker === r.actual.speaker).length}/${scoredResults.length}`);
      console.log(`  Series right:          ${scoredResults.filter((r) => r.analysis!.series === r.actual.series).length}/${scoredResults.length}`);
      console.log(`  Passage right:         ${scoredResults.filter((r) => normalizePassage(r.analysis!.passage) === normalizePassage(r.actual.passage)).length}/${scoredResults.length}`);

      console.log(chalk.bold("\n  Worst cuts:"));
      for (const c of sum.worst) {
        console.log(`    #${c.id} seg ${c.segment} ${c.kind.padEnd(5)} ${c.actual} → ${c.suggested}  ${fmtErr(c.errorSeconds)}  ${chalk.gray(c.title)}`);
      }

      console.log(chalk.bold("\n  Confidence calibration") + chalk.gray(` (deserved: high ≤${NEAR_SECONDS}s, medium ≤${FAR_SECONDS}s, else low)`));
      for (const level of ["high", "medium", "low"] as const) {
        const c = sum.confidence[level];
        if (c.count === 0) continue;
        console.log(`    ${level.padEnd(6)} ${c.count} sermons, ${c.deserved} deserved it, median worst cut ${c.medianMaxError ?? "—"}s`);
      }
      console.log(`    matched: ${pct(Math.round(sum.confidenceMatchRate * sum.sermons), sum.sermons)}`);

      const outDir = path.join(cacheDir, "results");
      fs.mkdirSync(outDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const outFile = path.join(outDir, `${stamp}${opts.label ? `-${String(opts.label).replace(/[^\w.-]/g, "_")}` : ""}.json`);
      const config = {
        backend: opts.backend,
        model: useOllama ? opts.model : process.env.SERMON_ANALYZER_MODEL ?? "claude default",
        think: useOllama ? opts.think ?? "default" : null,
        jsonFormat: useOllama ? !!opts.jsonFormat : null,
        label: opts.label ?? null,
      };
      fs.writeFileSync(outFile, JSON.stringify({ config, summary: sum, results }, null, 2));
      console.log(chalk.gray(`\nFull results: ${outFile}`));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`\nError: ${msg}`));
      process.exitCode = 1;
    } finally {
      await disconnectDb();
    }
  });
