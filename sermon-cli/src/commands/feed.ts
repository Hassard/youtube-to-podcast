import { Command } from "commander";
import chalk from "chalk";
import ora from "ora";
import inquirer from "inquirer";
import { validateEnv, getEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";
import { generateAndUploadFeed } from "../services/rss";
import { uploadImage } from "../services/storage";

const generateCommand = new Command("generate")
  .description("Regenerate the podcast RSS feed and upload to R2")
  .action(async () => {
    validateEnv();
    const spinner = ora("Generating RSS feed...").start();
    try {
      const feedUrl = await generateAndUploadFeed();
      spinner.succeed(`Feed uploaded: ${feedUrl}`);
    } catch (error: unknown) {
      spinner.fail("Failed to generate feed");
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(msg));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });

const validateCommand = new Command("validate")
  .description("Validate the published podcast feed")
  .action(async () => {
    validateEnv();
    const env = getEnv();
    const feedUrl = `${env.S3_PUBLIC_URL}/feed.xml`;
    const spinner = ora(`Fetching ${feedUrl}...`).start();

    try {
      const res = await fetch(feedUrl);
      if (!res.ok) {
        throw new Error(`Feed returned HTTP ${res.status}`);
      }
      const xml = await res.text();
      spinner.succeed("Feed fetched");

      const checks: { label: string; pass: boolean; detail?: string }[] = [];

      checks.push({
        label: "Has <itunes:author>",
        pass: xml.includes("<itunes:author>"),
      });
      checks.push({
        label: "Has <itunes:image>",
        pass: xml.includes("<itunes:image"),
      });
      checks.push({
        label: "Has <itunes:category>",
        pass: xml.includes("<itunes:category"),
      });
      checks.push({
        label: "Has <itunes:explicit>",
        pass: xml.includes("<itunes:explicit>"),
      });
      checks.push({
        label: "Has <enclosure>",
        pass: xml.includes("<enclosure"),
      });

      console.log(chalk.bold("\nFeed validation:\n"));
      for (const c of checks) {
        const icon = c.pass ? chalk.green("✓") : chalk.red("✗");
        console.log(`  ${icon} ${c.label}`);
      }

      const allPassed = checks.every((c) => c.pass);
      console.log();
      if (allPassed) {
        console.log(chalk.green("All checks passed."));
      } else {
        console.log(chalk.red("Some checks failed."));
        process.exit(1);
      }
    } catch (error: unknown) {
      spinner.fail("Validation failed");
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(msg));
      process.exit(1);
    }
  });

const setupCommand = new Command("setup")
  .description("Set up the podcast feed for the first time")
  .action(async () => {
    validateEnv();
    const db = getDb();

    try {
      let church = await db.church.findFirst();
      if (!church) {
        // First run on an empty database: create the church everything hangs off.
        const { churchName } = await inquirer.prompt([
          {
            type: "input",
            name: "churchName",
            message: "Church name:",
            validate: (v: string) => v.trim().length > 0 || "Church name is required",
          },
        ]);
        church = await db.church.create({ data: { name: churchName.trim() } });
      }

      const existing = await db.podcastFeed.findFirst({
        where: { church_id: church.id },
      });

      const defaults = existing || {
        title: `${church.name} Sermons`,
        description: `Weekly sermons from ${church.name}`,
        author: church.name,
        email: "",
        category: "Religion & Spirituality",
        subcategory: "Christianity",
      };

      const answers = await inquirer.prompt([
        { type: "input", name: "title", message: "Feed title:", default: defaults.title },
        { type: "input", name: "description", message: "Description:", default: defaults.description },
        { type: "input", name: "author", message: "Author:", default: defaults.author },
        { type: "input", name: "email", message: "Contact email:", default: defaults.email },
        { type: "input", name: "category", message: "iTunes category:", default: defaults.category },
        { type: "input", name: "subcategory", message: "iTunes subcategory:", default: defaults.subcategory },
        { type: "input", name: "imagePath", message: "Cover art image path (1400x1400 min, jpg/png):" },
        { type: "input", name: "websiteUrl", message: "Website URL (optional):", default: existing?.website_url || "" },
      ]);

      let imageUrl = existing?.image_url || "";
      if (answers.imagePath) {
        const spinner = ora("Uploading cover art...").start();
        imageUrl = await uploadImage(answers.imagePath, "feed-cover");
        spinner.succeed(`Cover art uploaded: ${imageUrl}`);
      }

      if (!imageUrl) {
        console.log(chalk.yellow("Warning: No cover art image. Apple Podcasts requires one."));
      }

      if (existing) {
        await db.podcastFeed.update({
          where: { id: existing.id },
          data: {
            title: answers.title,
            description: answers.description,
            author: answers.author,
            email: answers.email,
            category: answers.category,
            subcategory: answers.subcategory || null,
            image_url: imageUrl,
            website_url: answers.websiteUrl || null,
          },
        });
      } else {
        await db.podcastFeed.create({
          data: {
            church_id: church.id,
            title: answers.title,
            description: answers.description,
            author: answers.author,
            email: answers.email,
            category: answers.category,
            subcategory: answers.subcategory || null,
            image_url: imageUrl,
            website_url: answers.websiteUrl || null,
          },
        });
      }

      const spinner = ora("Generating RSS feed...").start();
      const feedUrl = await generateAndUploadFeed();
      spinner.succeed(`Feed created: ${feedUrl}`);

      console.log(chalk.green.bold("\nPodcast feed setup complete!"));
      console.log(`Submit this URL to Spotify/Apple Podcasts: ${feedUrl}`);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`Error: ${msg}`));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });

export const feedCommand = new Command("feed")
  .description("Manage the podcast RSS feed")
  .addCommand(generateCommand)
  .addCommand(validateCommand)
  .addCommand(setupCommand);
