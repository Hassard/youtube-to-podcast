import { Command } from "commander";
import chalk from "chalk";
import inquirer from "inquirer";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { generateAndUploadFeed } from "../services/rss";
import { deleteFile, keyFromPublicUrl } from "../services/storage";
import { formatTime } from "../utils/validation";
import type { Segment } from "../utils/validation";

function fail(error: unknown): void {
  const msg = error instanceof Error ? error.message : String(error);
  console.error(chalk.red(`\nError: ${msg}`));
  process.exitCode = 1;
}

function parseId(raw: string): number {
  const id = parseInt(raw, 10);
  if (!Number.isInteger(id) || id <= 0 || String(id) !== raw.trim()) {
    throw new Error(`Invalid sermon ID: ${raw}`);
  }
  return id;
}

export const draftsCommand = new Command("drafts")
  .description("List draft sermons (saved but not yet in the feed)")
  .action(async () => {
    validateEnv();
    const db = getDb();
    try {
      const drafts = await db.sermon.findMany({
        where: { published_at: null },
        include: { speaker: true, series: true },
        orderBy: { date: "desc" },
      });
      if (drafts.length === 0) {
        console.log("No drafts.");
        return;
      }
      console.log(chalk.bold("\nDrafts:\n"));
      for (const s of drafts) {
        const segs = (s.segments as Segment[] | null)?.map((x) => `${x.start}-${x.end}`).join(", ") ?? "full";
        console.log(`  #${s.id}  ${s.date.toISOString().slice(0, 10)}  ${chalk.bold(s.title)}`);
        console.log(`        ${s.reference} · ${s.speaker.name} · ${s.series.name} · ${s.duration ? formatTime(s.duration) : "?"}`);
        console.log(chalk.gray(`        segments: ${segs}`));
        if (s.audio_url) console.log(chalk.gray(`        ${s.audio_url}`));
        if (s.youtube_url) console.log(chalk.gray(`        ${s.youtube_url}`));
      }
      console.log();
    } catch (e) {
      fail(e);
    } finally {
      await disconnectDb();
    }
  });

export const approveCommand = new Command("approve")
  .description("Publish a draft sermon to the podcast feed")
  .argument("<id>", "Draft sermon ID (see `sermon-cli drafts`)")
  .option("--title <title>", "Replace the title")
  .option("--summary <text>", "Replace the description")
  .option("--passage <passage>", "Replace the Bible passage")
  .action(async (rawId: string, opts: { title?: string; summary?: string; passage?: string }) => {
    validateEnv();
    const db = getDb();
    try {
      const id = parseId(rawId);
      const sermon = await db.sermon.findUnique({ where: { id } });
      if (!sermon) throw new Error(`Sermon #${id} not found`);
      if (sermon.published_at) throw new Error(`Sermon #${id} is already published`);

      const data: Record<string, unknown> = { published_at: new Date() };
      if (opts.title) data.title = opts.title;
      if (opts.summary !== undefined) data.summary = opts.summary;
      if (opts.passage) {
        data.reference = opts.passage;
        const bookName = opts.passage.split(/\s+\d/)[0].trim();
        const book =
          (await db.book.findFirst({ where: { name: bookName } })) ??
          (await db.book.create({ data: { name: bookName } }));
        data.book_id = book.id;
      }

      await db.sermon.update({ where: { id }, data });
      console.log(chalk.green(`✓ Sermon #${id} published`));

      const feedUrl = await generateAndUploadFeed();
      console.log(chalk.green(`✓ Feed updated: ${feedUrl}`));
    } catch (e) {
      fail(e);
    } finally {
      await disconnectDb();
    }
  });

export const rejectCommand = new Command("reject")
  .description("Delete a draft sermon and its audio file")
  .argument("<id>", "Draft sermon ID (see `sermon-cli drafts`)")
  .option("-y, --yes", "Don't ask for confirmation")
  .action(async (rawId: string, opts: { yes?: boolean }) => {
    const env = validateEnv();
    const db = getDb();
    try {
      const id = parseId(rawId);
      const sermon = await db.sermon.findUnique({ where: { id } });
      if (!sermon) throw new Error(`Sermon #${id} not found`);
      if (sermon.published_at) {
        throw new Error(`Sermon #${id} is published; reject only deletes drafts`);
      }

      if (!opts.yes) {
        const { ok } = await inquirer.prompt({
          type: "confirm",
          name: "ok",
          message: `Delete draft #${id} "${sermon.title}" and its audio?`,
          default: false,
        });
        if (!ok) {
          console.log("Aborted.");
          return;
        }
      }

      await db.sermon.delete({ where: { id } });
      console.log(chalk.green(`✓ Draft #${id} deleted`));

      if (sermon.audio_url) {
        const key = keyFromPublicUrl(sermon.audio_url, env.S3_PUBLIC_URL);
        const shared = await db.sermon.count({ where: { audio_url: sermon.audio_url } });
        if (!key) {
          console.log(chalk.yellow(`  Audio not removed: ${sermon.audio_url} isn't under S3_PUBLIC_URL`));
        } else if (shared > 0) {
          console.log(chalk.yellow(`  Audio not removed: another sermon still uses ${key}`));
        } else {
          await deleteFile(key);
          console.log(chalk.green(`✓ Deleted ${key}`));
        }
      }
    } catch (e) {
      fail(e);
    } finally {
      await disconnectDb();
    }
  });
