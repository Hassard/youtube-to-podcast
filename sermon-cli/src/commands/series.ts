import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import inquirer from "inquirer";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { uploadImage } from "../services/storage";
import { generateAndUploadFeed } from "../services/rss";

const updateImageCommand = new Command("update-image")
  .description("Upload or replace cover art for a series")
  .action(async () => {
    validateEnv();
    const db = getDb();

    try {
      const seriesList = await db.series.findMany({
        where: { enabled: true },
        include: { _count: { select: { sermons: true } } },
      });

      if (seriesList.length === 0) {
        throw new Error("No series found in database");
      }

      const { selected } = await inquirer.prompt({
        type: "list",
        name: "selected",
        message: "Select series:",
        choices: seriesList.map((s) => ({
          name: `${s.name} (${s._count.sermons} sermons)${s.image_url ? " — has image" : ""}`,
          value: s.id,
        })),
      });

      const series = seriesList.find((s) => s.id === selected)!;

      if (series.image_url) {
        console.log(`  Current image: ${series.image_url}`);
      }

      const { imagePath } = await inquirer.prompt({
        type: "input",
        name: "imagePath",
        message: "Image path (jpg/png, 1400x1400 min):",
      });

      if (!imagePath || !imagePath.trim()) {
        console.log("Aborted.");
        return;
      }

      const spinner = ora("Uploading cover art...").start();
      const slug = series.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
      const imageUrl = await uploadImage(imagePath.trim(), `series-${slug}`);

      await db.series.update({
        where: { id: series.id },
        data: { image_url: imageUrl },
      });
      spinner.succeed(`Cover art uploaded: ${imageUrl}`);

      spinner.start("Updating podcast feed...");
      const feedUrl = await generateAndUploadFeed();
      spinner.succeed(`Feed updated: ${feedUrl}`);

      console.log(chalk.green.bold("\nSeries image updated!"));
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`Error: ${msg}`));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });

export const seriesCommand = new Command("series")
  .description("Manage sermon series")
  .addCommand(updateImageCommand);
