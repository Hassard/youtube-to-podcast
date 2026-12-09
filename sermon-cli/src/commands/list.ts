import { Command } from "commander";
import chalk from "chalk";
import { validateEnv } from "../config/env";
import { getDb, disconnectDb } from "../db/client";

export const listCommand = new Command("list")
  .description("List speakers, series, or sermons")
  .argument("[resource]", "Resource to list: speakers, series, sermons", "sermons")
  .action(async (resource: string) => {
    validateEnv();
    const db = getDb();

    try {
      switch (resource) {
        case "speakers": {
          const speakers = await db.speaker.findMany({
            where: { enabled: true },
            include: { church: true },
          });
          console.log(chalk.bold("\nSpeakers:\n"));
          for (const s of speakers) {
            console.log(`  ${s.name} — ${s.church.name}`);
          }
          break;
        }

        case "series": {
          const series = await db.series.findMany({
            where: { enabled: true },
            include: { church: true, _count: { select: { sermons: true } } },
          });
          console.log(chalk.bold("\nSeries:\n"));
          for (const s of series) {
            console.log(
              `  ${s.name} — ${s.church.name} (${s._count.sermons} sermons)`
            );
          }
          break;
        }

        case "sermons": {
          const sermons = await db.sermon.findMany({
            where: { enabled: true },
            include: { speaker: true },
            orderBy: { date: "desc" },
          });
          console.log(chalk.bold("\nSermons:\n"));
          for (const s of sermons) {
            const published = s.published_at ? chalk.green("published") : chalk.gray("draft");
            const duration = s.duration
              ? `${Math.floor(s.duration / 60)}m`
              : "";
            console.log(
              `  ${s.date.toISOString().slice(0, 10)}  ${s.title}  —  ${s.speaker.name}  [${published}]  ${duration}`
            );
          }
          break;
        }

        default:
          console.error(`Unknown resource: ${resource}. Use: speakers, series, sermons`);
          process.exit(1);
      }
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      console.error(chalk.red(`Error: ${msg}`));
      process.exit(1);
    } finally {
      await disconnectDb();
    }
  });
