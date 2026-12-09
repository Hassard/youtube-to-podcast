import os from "os";
import path from "path";
import { Command } from "commander";
import chalk from "chalk";
import { validateEnv } from "../config/env";
import type { Env } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { youtubeUrlSchema } from "../utils/validation";
import {
  canonicalVideoUrl,
  extractVideoId,
  findRecentStreams,
  getTranscript,
  getVideoInfo,
  londonDate,
  mostRecentSundayLondon,
  releaseTimestampToLondon,
} from "../services/youtube";
import type { VideoInfo } from "../services/youtube";
import {
  analyzeSermon,
  loadNames,
  loadStyleExamples,
  loadWorkedExamples,
  loadChurchName,
} from "../services/sermon-analyzer";
import type { Analysis } from "../services/sermon-analyzer";
import { selectBackend } from "../services/llm-backend";
import { runPublishPipeline } from "../services/publish-pipeline";
import type { PipelineReporter } from "../services/publish-pipeline";
import {
  draftReadyNotification,
  failureNotification,
  notify,
  notReadyNotification,
  segmentsDuration,
} from "../services/notify";
import type { NotReadyReason } from "../services/notify";
import { formatTime } from "../utils/validation";
import { evalCommand } from "./auto-eval";
import { readTextObject, writeTextObject } from "../services/storage";
import {
  FAILURE_STATE_KEY,
  failureSignature,
  parseFailureState,
  recordFailure,
  shouldNotifyFailure,
} from "../services/failure-dedupe";
import type { FailureState } from "../services/failure-dedupe";

/** How many of the newest streams to consider (a Sunday can have two). */
const RECENT_STREAMS = 3;

interface AutoOptions {
  url?: string;
  dryRun?: boolean;
  finalAttempt?: boolean;
}

type Outcome = "drafted" | "dry-run" | "exists" | "not-sunday" | "not-ready" | "failed";

/** Thrown with the step name so failure notifications say where it broke. */
class StepError extends Error {
  constructor(public step: string, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause));
  }
}

async function step<T>(name: string, fn: () => Promise<T>): Promise<T> {
  console.log(chalk.gray(`→ ${name}`));
  try {
    return await fn();
  } catch (e) {
    throw e instanceof StepError ? e : new StepError(name, e);
  }
}

const logReporter: PipelineReporter = {
  start: (text) => console.log(chalk.gray(`  … ${text}`)),
  succeed: (text) => console.log(chalk.green(`  ✓ ${text}`)),
  update: (text) => console.log(chalk.gray(`    ${text}`)),
  pause: () => {},
  resume: () => {},
};

function cacheDir(env: Env): string {
  return env.SERMON_CACHE_DIR ?? path.join(os.tmpdir(), "sermon-cache");
}

function describeInfo(info: VideoInfo): string {
  const started = info.releaseTimestamp
    ? releaseTimestampToLondon(info.releaseTimestamp)
    : "unknown start";
  return (
    `${info.title} (${started}, ${formatTime(info.durationSeconds)}) — ` +
    `live_status=${info.liveStatus ?? "?"} processed=${info.processed} captions=${info.hasCaptions}`
  );
}

function printAnalysis(a: Analysis): void {
  console.log(chalk.bold("\nAnalysis:"));
  console.log(`  Title:      ${a.title}`);
  console.log(`  Speaker:    ${a.speaker}`);
  console.log(`  Series:     ${a.series}`);
  console.log(`  Passage:    ${a.passage}`);
  console.log(`  Segments:   ${a.segments.map((s) => `${s.start}-${s.end}`).join(", ")} (${formatTime(segmentsDuration(a.segments))})`);
  console.log(`  Confidence: ${a.confidence}`);
  console.log(`  Summary:    ${a.summary}`);
  if (a.notes) console.log(`  Notes:      ${a.notes}`);
  console.log();
}

/** Resolves "new:<name>" by creating the speaker/series; returns the final name. */
async function resolveName(
  kind: "speaker" | "series",
  value: string
): Promise<{ name: string; created: boolean }> {
  const m = value.match(/^new:\s*(.+)$/);
  if (!m) return { name: value, created: false };
  const name = m[1].trim();
  const db = getDb();
  const church = await db.church.findFirst();
  if (!church) throw new Error("No church found in database");

  // A same-named row may exist but be disabled, or have been created by an
  // earlier run; reuse it rather than duplicating.
  const existing =
    kind === "speaker"
      ? await db.speaker.findFirst({ where: { name } })
      : await db.series.findFirst({ where: { name } });
  if (existing) return { name, created: false };

  if (kind === "speaker") {
    await db.speaker.create({ data: { name, church_id: church.id } });
  } else {
    await db.series.create({ data: { name, church_id: church.id } });
  }
  console.log(chalk.yellow(`  Created ${kind} "${name}"`));
  return { name, created: true };
}

async function processStream(
  url: string,
  env: Env,
  opts: AutoOptions,
  sunday: string | null
): Promise<Outcome> {
  const db = getDb();
  const id = extractVideoId(url)!;
  console.log(chalk.bold(`\n${url}`));

  // Idempotency: stored URLs vary (youtu.be, &t=…), so match on the video ID.
  const existing = await step("check for an existing sermon", () =>
    db.sermon.findFirst({ where: { youtube_url: { contains: id } } })
  );
  if (existing) {
    const state = existing.published_at ? "published" : "draft";
    if (!opts.dryRun) {
      console.log(`  Already have sermon #${existing.id} (${state}) — nothing to do.`);
      return "exists";
    }
    // Lets a dry run exercise the whole analysis on a real past stream.
    console.log(`  Already have sermon #${existing.id} (${state}) — dry run, analysing anyway.`);
  }

  const info = await step("fetch video info", () => getVideoInfo(url));
  console.log(`  ${describeInfo(info)}`);

  if (sunday) {
    const streamDay = info.releaseTimestamp ? londonDate(new Date(info.releaseTimestamp * 1000)) : null;
    if (streamDay !== sunday) {
      console.log(`  Not from Sunday ${sunday} (${streamDay ?? "no start time"}) — skipping.`);
      return "not-sunday";
    }
  }

  let notReady: NotReadyReason | null = null;
  if (!info.processed) notReady = "not-processed";
  else if (!info.hasCaptions) notReady = "no-captions";
  if (notReady) {
    console.log(chalk.yellow(`  Not ready: ${notReady}`));
    if (opts.finalAttempt) {
      await notify(notReadyNotification({ reason: notReady, videoUrl: url, videoTitle: info.title }), env);
    }
    return "not-ready";
  }

  const transcript = await step("download captions", () => getTranscript(url));

  const analysis = await step("analyse with LLM", async () => {
    const backend = selectBackend(env);
    console.log(chalk.gray(`  Backend: ${backend.description}`));
    await backend.preflight();
    const [church, names, workedExamples, styleExamples] = await Promise.all([
      loadChurchName(db),
      loadNames(db),
      loadWorkedExamples(db, env.SERMON_WORKED_EXAMPLES, { cacheDir: cacheDir(env) }),
      loadStyleExamples(db),
    ]);
    const { analysis, attempts } = await analyzeSermon({
      church,
      video: { title: info.title, description: info.description, durationSeconds: info.durationSeconds },
      transcript,
      speakers: names.speakers,
      series: names.series,
      styleExamples,
      workedExamples,
    }, backend.ask ? { claude: backend.ask } : {});
    if (attempts > 1) console.log(chalk.yellow(`  (needed ${attempts} attempts)`));
    return analysis;
  });
  printAnalysis(analysis);

  if (opts.dryRun) {
    console.log(chalk.cyan("Dry run — no extraction, upload or database changes."));
    return "dry-run";
  }

  const speaker = await step("resolve speaker", () => resolveName("speaker", analysis.speaker));
  const series = await step("resolve series", () => resolveName("series", analysis.series));

  const date = info.releaseTimestamp
    ? releaseTimestampToLondon(info.releaseTimestamp)
    : releaseTimestampToLondon(Math.floor(Date.now() / 1000));

  const result = await step("extract, upload and save draft", () =>
    runPublishPipeline(
      {
        source: { type: "youtube", url },
        segments: analysis.segments,
        title: analysis.title,
        speakerName: speaker.name,
        seriesName: series.name,
        passage: analysis.passage,
        date,
        summary: analysis.summary,
      },
      { draft: true, reporter: logReporter }
    )
  );

  console.log(chalk.green.bold(`\nDraft #${result.sermonId} saved.`));
  console.log(`  Audio: ${result.audioUrl}`);
  console.log(`  Approve with: sermon-cli approve ${result.sermonId}`);

  await notify(
    draftReadyNotification({
      sermonId: result.sermonId,
      analysis,
      speaker: speaker.name,
      series: series.name,
      createdSpeaker: speaker.created,
      createdSeries: series.created,
      durationSeconds: result.durationSeconds,
      audioUrl: result.audioUrl,
    }),
    env
  );
  return "drafted";
}

interface Failure {
  step: string;
  message: string;
  url?: string;
}

function toFailure(e: unknown, fallbackStep: string, url?: string): Failure {
  const f = {
    step: e instanceof StepError ? e.step : fallbackStep,
    message: e instanceof Error ? e.message : String(e),
    url,
  };
  console.error(chalk.red(`\nFailed at "${f.step}"${url ? ` (${url})` : ""}: ${f.message}`));
  return f;
}

/**
 * Sends one notification for all of this run's failures. On scheduled runs
 * the same failure is pushed once per Sunday plus on the final attempt;
 * the hourly runs in between only log it.
 */
async function reportFailures(
  failures: Failure[],
  env: Env,
  sunday: string | null,
  finalAttempt: boolean
): Promise<void> {
  const signature = failureSignature(
    failures.map((f) => f.step).join("|"),
    failures.map((f) => f.message.split("\n").find((l) => l.trim()) ?? "").join("|")
  );

  let state: FailureState | null = null;
  if (sunday) {
    try {
      state = parseFailureState(await readTextObject(FAILURE_STATE_KEY));
    } catch (e) {
      console.error(`Couldn't read failure state (notifying anyway): ${(e as Error).message}`);
    }
    if (!shouldNotifyFailure(state, sunday, signature, finalAttempt)) {
      console.log("Same failure was already notified for this Sunday — not notifying again until the final attempt.");
      return;
    }
  }

  const n =
    failures.length === 1
      ? failureNotification({ step: failures[0].step, error: failures[0].message, videoUrl: failures[0].url })
      : {
          title: `Sermon automation failed (${failures.length} streams)`,
          message: failures
            .map((f) => `${f.step}: ${f.message.split("\n").find((l) => l.trim()) ?? ""}`)
            .join("\n")
            .slice(0, 600),
          url: failures.find((f) => f.url)?.url,
        };
  await notify(n, env);

  if (sunday) {
    try {
      await writeTextObject(FAILURE_STATE_KEY, JSON.stringify(recordFailure(state, sunday, signature)));
    } catch (e) {
      console.error(`Couldn't save failure state: ${(e as Error).message}`);
    }
  }
}

export const autoCommand = new Command("auto")
  .description("Draft the latest Sunday sermon automatically (run it on a schedule)")
  .option("--url <youtube-url>", "Process this video instead of looking up Sunday's streams")
  .option("--dry-run", "Print the analysis; skip extraction, upload and database writes")
  .option("--final-attempt", "Notify if the stream still isn't ready (last scheduled run)")
  .action(async (opts: AutoOptions) => {
    const env = validateEnv();
    const failures: Failure[] = [];
    // Scheduled runs dedupe failure pushes per Sunday; manual --url runs always report.
    const sundayForDedupe = opts.url ? null : mostRecentSundayLondon(new Date());

    try {
      // One up-front check so a database outage is one failure, not one per stream.
      await step("connect to database", () => getDb().$queryRaw`SELECT 1`);

      let urls: string[];
      let sunday: string | null = null;

      if (opts.url) {
        youtubeUrlSchema.parse(opts.url);
        const id = extractVideoId(opts.url);
        if (!id) throw new StepError("parse --url", `Couldn't find a video ID in ${opts.url}`);
        urls = [canonicalVideoUrl(id)];
      } else {
        const channelId = env.YOUTUBE_CHANNEL_ID;
        if (!channelId) {
          throw new Error("Set YOUTUBE_CHANNEL_ID in .env to your church's YouTube channel ID (or pass --url)");
        }
        sunday = mostRecentSundayLondon(new Date());
        console.log(`Looking for Sunday ${sunday}'s streams on channel ${channelId}`);
        const streams = await step("list recent streams", () =>
          findRecentStreams(channelId, RECENT_STREAMS)
        );
        urls = streams.map((s) => s.url);
      }

      const outcomes: Outcome[] = [];
      for (const url of urls) {
        try {
          outcomes.push(await processStream(url, env, opts, sunday));
        } catch (e) {
          outcomes.push("failed");
          failures.push(toFailure(e, "unknown step", url));
        }
      }

      if (sunday && !outcomes.some((o) => o !== "not-sunday")) {
        console.log(`No streams from Sunday ${sunday} found.`);
        if (opts.finalAttempt) {
          await notify(
            {
              title: "Sermon not drafted: no Sunday stream",
              message: `No stream from Sunday ${sunday} was found on the channel.`,
            },
            env
          );
        }
      }
    } catch (e) {
      failures.push(toFailure(e, "setup"));
    } finally {
      await disconnectDb();
    }

    if (failures.length > 0) {
      await reportFailures(failures, env, sundayForDedupe, Boolean(opts.finalAttempt));
      process.exitCode = 1;
    }
  })
  .addCommand(evalCommand);
