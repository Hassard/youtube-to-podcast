import fs from "fs";
import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import inquirer from "inquirer";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { youtubeUrlSchema, segmentsSchema } from "../utils/validation";
import { uploadImage } from "../services/storage";
import {
  runPublishPipeline,
  formatMinutesSeconds,
  type PipelineReporter,
} from "../services/publish-pipeline";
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

export const publishCommand = new Command("publish")
  .description("Publish a sermon to the podcast feed")
  .option("--url <youtube-url>", "YouTube video URL")
  .option("--file <path>", "Local audio/video file path")
  .option("--segments <segments>", "Time segments (HH:MM:SS-HH:MM:SS,...)")
  .option("--title <title>", "Sermon title")
  .option("--speaker <name>", "Speaker name")
  .option("--series <name>", "Series name")
  .option("--passage <passage>", "Bible passage reference")
  .option("--date <date>", "Sermon date and time (YYYY-MM-DD HH:MM:SS)", new Date().toISOString().slice(0, 19).replace("T", " "))
  .option("--summary <text>", "Brief description")
  .action(async (opts) => {
    validateEnv();
    const db = getDb();

    try {
      // Determine audio source
      let sourceType: "youtube" | "file";
      let url: string | null = null;
      let filePath: string | null = null;

      if (opts.file) {
        sourceType = "file";
        filePath = opts.file as string;
        if (!fs.existsSync(filePath)) {
          throw new Error(`File not found: ${filePath}`);
        }
      } else if (opts.url) {
        sourceType = "youtube";
        url = opts.url;
        youtubeUrlSchema.parse(url);
      } else {
        const { source } = await inquirer.prompt({
          type: "list",
          name: "source",
          message: "Audio source:",
          choices: ["YouTube", "Local file"],
        });
        sourceType = source === "YouTube" ? "youtube" : "file";

        if (sourceType === "youtube") {
          url = (
            await inquirer.prompt({
              type: "input",
              name: "url",
              message: "YouTube URL:",
              validate: (v: string) => {
                const r = youtubeUrlSchema.safeParse(v);
                return r.success || r.error.issues[0].message;
              },
            })
          ).url;
          youtubeUrlSchema.parse(url);
        } else {
          filePath = (
            await inquirer.prompt({
              type: "input",
              name: "filePath",
              message: "File path:",
              validate: (v: string) =>
                fs.existsSync(v.trim()) || "File not found",
            })
          ).filePath.trim();
        }
      }

      let segments: Segment[] | undefined;
      if (opts.segments) {
        segments = parseSegments(opts.segments);
      } else {
        const { hasSegments } = await inquirer.prompt({
          type: "confirm",
          name: "hasSegments",
          message: "Extract specific segments?",
          default: false,
        });
        if (hasSegments) {
          const { raw } = await inquirer.prompt({
            type: "input",
            name: "raw",
            message: "Segments (HH:MM:SS-HH:MM:SS, comma-separated):",
          });
          segments = parseSegments(raw);
        }
      }

      // Fetch speakers and series for interactive selection
      const speakers = await db.speaker.findMany({ where: { enabled: true } });
      const seriesList = await db.series.findMany({ where: { enabled: true } });

      const title =
        opts.title ||
        (
          await inquirer.prompt({
            type: "input",
            name: "title",
            message: "Sermon title:",
          })
        ).title;

      // Speaker selection with "Create new" option
      let speakerName: string;
      if (opts.speaker) {
        speakerName = opts.speaker;
      } else {
        const { speaker: picked } = await inquirer.prompt({
          type: "list",
          name: "speaker",
          message: "Speaker:",
          choices: [...speakers.map((s) => s.name), new inquirer.Separator(), "➕ Create new speaker"],
        });
        if (picked === "➕ Create new speaker") {
          const { newName } = await inquirer.prompt({
            type: "input",
            name: "newName",
            message: "New speaker name:",
          });
          const church = await db.church.findFirst();
          const created = await db.speaker.create({
            data: { name: newName, church_id: church!.id },
          });
          speakers.push(created);
          speakerName = newName;
          console.log(chalk.green(`  Speaker "${newName}" created`));
        } else {
          speakerName = picked;
        }
      }

      // Series selection with "Create new" option
      let seriesName: string;
      if (opts.series) {
        seriesName = opts.series;
      } else {
        const { series: picked } = await inquirer.prompt({
          type: "list",
          name: "series",
          message: "Series:",
          choices: [...seriesList.map((s) => s.name), new inquirer.Separator(), "➕ Create new series"],
        });
        if (picked === "➕ Create new series") {
          const { newName } = await inquirer.prompt({
            type: "input",
            name: "newName",
            message: "New series name:",
          });
          const church = await db.church.findFirst();
          const created = await db.series.create({
            data: { name: newName, church_id: church!.id },
          });
          seriesList.push(created);
          seriesName = newName;
          console.log(chalk.green(`  Series "${newName}" created`));
        } else {
          seriesName = picked;
        }
      }

      // Check if series has cover art, prompt if not
      const selectedSeries = seriesList.find((s) => s.name === seriesName);
      let seriesImageUrl = selectedSeries?.image_url || null;
      if (!seriesImageUrl) {
        const { imagePath } = await inquirer.prompt({
          type: "input",
          name: "imagePath",
          message: `Series "${seriesName}" has no cover art. Image path (jpg/png, 1400x1400 min, or press Enter to skip):`,
        });
        if (imagePath && imagePath.trim()) {
          const slug = seriesName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
          seriesImageUrl = await uploadImage(imagePath.trim(), `series-${slug}`);
          await db.series.update({
            where: { id: selectedSeries!.id },
            data: { image_url: seriesImageUrl },
          });
          console.log(chalk.green(`  Series cover art uploaded`));
        }
      }

      const passage =
        opts.passage ||
        (
          await inquirer.prompt({
            type: "input",
            name: "passage",
            message: "Bible passage (e.g. John 3:16-21):",
          })
        ).passage;

      const date =
        (
          await inquirer.prompt({
            type: "input",
            name: "date",
            message: "Sermon date and time (YYYY-MM-DD HH:MM:SS):",
            default: opts.date,
          })
        ).date;

      const summary =
        opts.summary ||
        (
          await inquirer.prompt({
            type: "input",
            name: "summary",
            message: "Episode description:",
          })
        ).summary || "";

      // Confirmation
      console.log(chalk.bold("\nPublish summary:"));
      console.log(`  Title:    ${title}`);
      console.log(`  Speaker:  ${speakerName}`);
      console.log(`  Series:   ${seriesName}`);
      console.log(`  Passage:  ${passage}`);
      console.log(`  Date:     ${date}`);
      console.log(`  Source:   ${sourceType === "youtube" ? url : filePath}`);
      if (segments) {
        console.log(`  Segments: ${segments.map((s) => `${s.start}-${s.end}`).join(", ")}`);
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

      const spinner = ora();
      const reporter: PipelineReporter = {
        start: (text) => {
          spinner.start(text);
        },
        succeed: (text) => {
          spinner.succeed(text);
        },
        update: (text) => {
          spinner.text = text;
        },
        pause: () => {
          spinner.stop();
        },
        resume: (text) => {
          spinner.start(text);
        },
      };

      let result;
      try {
        result = await runPublishPipeline(
          {
            source:
              sourceType === "youtube"
                ? { type: "youtube", url: url! }
                : { type: "file", path: filePath! },
            segments,
            title,
            speakerName,
            seriesName,
            passage,
            date,
            summary,
          },
          { draft: false, reporter }
        );
      } catch (error) {
        spinner.stop();
        throw error;
      }

      // Done
      console.log(chalk.green.bold("\nPublished successfully!"));
      console.log(`  Audio: ${result.audioUrl}`);
      console.log(`  Feed:  ${result.feedUrl}`);
      console.log(`  Duration: ${formatMinutesSeconds(result.durationSeconds)}`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`\nError: ${msg}`));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });
