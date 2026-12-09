import fs from "fs";
import path from "path";
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import inquirer from "inquirer";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { youtubeUrlSchema, segmentsSchema } from "../utils/validation";
import { extractAudio } from "../services/audio-extractor";
import { validateAudioFile } from "../services/validator";
import { writeMetadata } from "../services/metadata";
import { uploadAudio, getAudioVersion } from "../services/storage";
import { generateAndUploadFeed } from "../services/rss";
import type { Segment } from "../utils/validation";

function parseSegments(raw: string): Segment[] {
  const pairs = raw.split(",").map((s) => s.trim());
  const segments: Segment[] = [];
  for (const pair of pairs) {
    const [start, end] = pair.split("-").map((s) => s.trim());
    if (!start || !end) {
      throw new Error(`Invalid segment format: "${pair}". Use HH:MM:SS-HH:MM:SS`);
    }
    segments.push({ start, end });
  }
  return segmentsSchema.parse(segments);
}

export const republishCommand = new Command("republish")
  .description("Re-extract and re-upload audio for an existing sermon")
  .option("--id <sermon-id>", "Sermon ID to republish")
  .option("--url <youtube-url>", "New YouTube URL (defaults to original)")
  .option("--segments <segments>", "New time segments (HH:MM:SS-HH:MM:SS,...)")
  .option("--title <title>", "Update title")
  .option("--summary <text>", "Update description")
  .option("--date <date>", "Update sermon date (YYYY-MM-DD)")
  .action(async (opts) => {
    validateEnv();
    const db = getDb();

    try {
      // Select sermon to republish
      let sermonId: number;

      if (opts.id) {
        sermonId = parseInt(opts.id, 10);
      } else {
        // Drafts are included so bad auto-cut segments can be fixed before approve.
        const sermons = await db.sermon.findMany({
          include: { speaker: true },
          orderBy: { date: "desc" },
        });

        if (sermons.length === 0) {
          throw new Error("No sermons found");
        }

        const { selected } = await inquirer.prompt({
          type: "list",
          name: "selected",
          message: "Select sermon to republish:",
          choices: sermons.map((s) => ({
            name: `${s.date.toISOString().slice(0, 10)}  ${s.title}  —  ${s.speaker.name}${s.published_at ? "" : "  [draft]"}`,
            value: s.id,
          })),
        });
        sermonId = selected;
      }

      const sermon = await db.sermon.findUnique({
        where: { id: sermonId },
        include: { speaker: true, series: true },
      });

      if (!sermon) {
        throw new Error(`Sermon with ID ${sermonId} not found`);
      }

      console.log(chalk.bold("\nCurrent sermon:"));
      console.log(`  Title:    ${sermon.title}`);
      console.log(`  Speaker:  ${sermon.speaker.name}`);
      console.log(`  Date:     ${sermon.date.toISOString().slice(0, 10)}`);
      console.log(`  URL:      ${sermon.youtube_url || "none"}`);
      if (sermon.segments) {
        const segs = sermon.segments as Array<{ start: string; end: string }>;
        console.log(`  Segments: ${segs.map((s) => `${s.start}-${s.end}`).join(", ")}`);
      }
      console.log();

      // Determine what to update
      const reExtract = await (async () => {
        if (opts.url || opts.segments) return true;
        const { answer } = await inquirer.prompt({
          type: "confirm",
          name: "answer",
          message: "Re-extract audio? (new URL or segments)",
          default: true,
        });
        return answer;
      })();

      let url = sermon.youtube_url || "";
      let segments: Segment[] | undefined;
      let newTitle = opts.title || sermon.title;
      let newSummary = opts.summary !== undefined ? opts.summary : sermon.summary;

      if (reExtract) {
        if (opts.url) {
          url = opts.url;
          youtubeUrlSchema.parse(url);
        } else {
          const { newUrl } = await inquirer.prompt({
            type: "input",
            name: "newUrl",
            message: "YouTube URL:",
            default: sermon.youtube_url || undefined,
            validate: (v: string) => {
              const r = youtubeUrlSchema.safeParse(v);
              return r.success || r.error.issues[0].message;
            },
          });
          url = newUrl;
        }

        if (opts.segments) {
          segments = parseSegments(opts.segments);
        } else {
          const { raw } = await inquirer.prompt({
            type: "input",
            name: "raw",
            message: "Segments (HH:MM:SS-HH:MM:SS, comma-separated, empty for full audio):",
          });
          if (raw.trim()) {
            segments = parseSegments(raw);
          }
        }
      }

      if (!opts.title) {
        const { updatedTitle } = await inquirer.prompt({
          type: "input",
          name: "updatedTitle",
          message: "Title:",
          default: sermon.title,
        });
        newTitle = updatedTitle;
      }

      if (opts.summary === undefined) {
        const { updatedSummary } = await inquirer.prompt({
          type: "input",
          name: "updatedSummary",
          message: "Episode description:",
          default: sermon.summary,
        });
        newSummary = updatedSummary;
      }

      // Confirmation
      console.log(chalk.bold("\nRepublish summary:"));
      console.log(`  Title:    ${newTitle}`);
      if (reExtract) {
        console.log(`  URL:      ${url}`);
        if (segments) {
          console.log(`  Segments: ${segments.map((s) => `${s.start}-${s.end}`).join(", ")}`);
        } else {
          console.log(`  Segments: full audio`);
        }
      } else {
        console.log(`  Audio:    keeping existing`);
      }
      console.log();

      const { proceed } = await inquirer.prompt({
        type: "confirm",
        name: "proceed",
        message: "Proceed?",
        default: true,
      });

      if (!proceed) {
        console.log("Aborted.");
        return;
      }

      const updateData: Record<string, unknown> = {
        title: newTitle,
        summary: newSummary,
      };

      if (opts.date) {
        updateData.date = new Date(opts.date);
      }

      if (reExtract) {
        // 1. Extract audio
        const spinner = ora("Downloading audio from YouTube...").start();
        const reporter = {
          update: (text: string) => {
            spinner.text = text;
          },
          pause: () => {
            spinner.stop();
          },
          resume: (text: string) => {
            spinner.start(text);
          },
        };
        const extraction = await extractAudio(url, segments, reporter);
        spinner.succeed(
          `Audio extracted (${Math.round(extraction.durationSeconds / 60)}m ${extraction.durationSeconds % 60}s)`
        );

        // 2. Validate
        spinner.start("Validating audio...");
        await validateAudioFile(extraction.filePath);
        spinner.succeed("Audio validated");

        // 3. Write ID3 metadata
        spinner.start("Writing metadata...");
        const date = sermon.date.toISOString().slice(0, 10);
        writeMetadata(extraction.filePath, {
          title: newTitle,
          speaker: sermon.speaker.name,
          series: sermon.series.name,
          date,
          reference: sermon.reference,
          summary: newSummary,
        });
        spinner.succeed("Metadata written");

        // 4. Upload to R2 (versioned filename to bust CDN cache)
        spinner.start("Uploading to cloud storage...");
        const currentVersion = getAudioVersion(sermon.audio_url || "");
        const audioUrl = await uploadAudio(extraction.filePath, newTitle, date, currentVersion + 1);
        spinner.succeed("Uploaded to R2");

        // Clean up temp files
        fs.unlinkSync(extraction.filePath);
        const tmpDir = path.dirname(extraction.filePath);
        fs.rmSync(tmpDir, { recursive: true, force: true });

        updateData.audio_url = audioUrl;
        updateData.audio_file_size = extraction.fileSizeBytes;
        updateData.duration = extraction.durationSeconds;
        updateData.youtube_url = url;
        updateData.segments = segments || undefined;
      }

      // 5. Update DB
      const spinner = ora("Updating database...").start();
      await db.sermon.update({
        where: { id: sermonId },
        data: updateData,
      });
      spinner.succeed("Database updated");

      // 6. Regenerate feed
      spinner.start("Updating podcast feed...");
      const feedUrl = await generateAndUploadFeed();
      spinner.succeed("Feed updated");

      console.log(chalk.green.bold("\nRepublished successfully!"));
      console.log(`  Feed: ${feedUrl}`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`\nError: ${msg}`));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });
