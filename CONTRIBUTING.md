# Contributing

Thanks for helping. Bug reports, fixes, documentation improvements and stories of how your church uses this are all welcome.

## Before you start

- **Bugs:** open an issue with what you ran, what happened and what you expected. Include the command's output, with anything private (URLs, keys, names) removed.
- **Features:** open an issue first to talk it through, so your time isn't wasted on something that doesn't fit.
- **Security problems:** don't open an issue; see [SECURITY.md](SECURITY.md).

## Development setup

You need Node.js 20+, plus `yt-dlp` and `ffmpeg` if you want to run commands end to end.

```bash
cd sermon-cli
npm install
npm test          # unit tests, no database or network needed
npm run lint      # type-check, tests included
```

To try commands against a real database, run PostgreSQL in Docker (see the main README) and use a separate R2 bucket for testing.

## Guidelines

- Keep pull requests focused, and add or update tests for behaviour changes. Tests mock external tools (yt-dlp, ffmpeg, the LLM, S3), so they run offline.
- Never commit anything specific to one church's deployment: hostnames, bucket or Worker names, channel IDs, sermon IDs, tokens. These belong in `.env`, `eval-corrections.json`, `wrangler.toml` or `CLAUDE.local.md`, which are all gitignored.
- Run external commands through `utils/run-command.ts` (argument arrays, no shell) and validate user input with zod (`utils/validation.ts`).
- If you change the prompt or cutting rules in `services/sermon-analyzer.ts`, say how `auto eval` scores changed on your own sermons.
- `chalk`, `ora` and `inquirer` are pinned to their last CommonJS majors; don't upgrade them past that.

## Database changes

Edit `sermon-cli/prisma/schema.prisma`, then add a migration by hand. `prisma migrate dev` needs a shadow database and can hang against remote databases.

```bash
mkdir -p prisma/migrations/$(date -u +%Y%m%d%H%M%S)_describe_change
npx prisma migrate diff --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/<that folder>/migration.sql
npx prisma migrate deploy
npx prisma generate
```

Run `migrate diff` against a database that has all the existing migrations applied, and review the SQL before committing. Migrations must be safe on a database that already holds sermons.

## Licence

By contributing you agree that your contributions are licensed under the [MIT licence](LICENSE).
