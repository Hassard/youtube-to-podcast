#!/usr/bin/env node

import dotenv from "dotenv";
dotenv.config();

import { Command } from "commander";
import { publishCommand } from "./commands/publish";
import { republishCommand } from "./commands/republish";
import { listCommand } from "./commands/list";
import { feedCommand } from "./commands/feed";
import { seriesCommand } from "./commands/series";
import { autoCommand } from "./commands/auto";
import { draftsCommand, approveCommand, rejectCommand } from "./commands/drafts";

const program = new Command();

program
  .name("sermon-cli")
  .description("CLI for publishing sermons to the podcast feed")
  .version("0.1.0");

program.addCommand(publishCommand);
program.addCommand(republishCommand);
program.addCommand(listCommand);
program.addCommand(feedCommand);
program.addCommand(seriesCommand);
program.addCommand(autoCommand);
program.addCommand(draftsCommand);
program.addCommand(approveCommand);
program.addCommand(rejectCommand);

program.parse();
