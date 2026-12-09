# Sermons Archive

A CLI that turns a church's YouTube service recordings into a podcast: it cuts the reading and sermon from a stream, tags the MP3, uploads it to Cloudflare R2 (or other S3-compatible storage) and publishes a self-hosted RSS feed for Spotify and Apple Podcasts. Built for Legacurry Presbyterian Church and shared for other churches.

Anything specific to one deployment (hosts, cluster names, channel IDs, sermon IDs) belongs in `.env`, `eval-corrections.json`, `wrangler.toml` or `CLAUDE.local.md`, all gitignored, never in committed files.

## Packages

| Path | What |
|---|---|
| `sermon-cli/` | TypeScript CLI (Commander, Prisma, zod): publish, republish, feed, drafts, Sunday automation |
| `sermon-cli/prisma/` | Database schema and migrations |
| `sermon-cli/ops/` | Scheduling: macOS launchd (`macos/`), Kubernetes CronJob example (`kubernetes/`) |
| `podcast-proxy/` | Cloudflare Worker serving the R2 bucket publicly |

## Commands

```bash
cd sermon-cli
npx ts-node src/index.ts publish                # publish a sermon (interactive prompts or flags)
npx ts-node src/index.ts republish              # re-cut or correct an existing sermon
npx ts-node src/index.ts list sermons           # also: list speakers, list series
npx ts-node src/index.ts series update-image    # series cover art
npx ts-node src/index.ts feed generate          # regenerate the RSS feed (also: validate, setup)
npx ts-node src/index.ts auto --dry-run         # analyse Sunday's streams, print only
npx ts-node src/index.ts auto --url '<url>'     # draft one video
npx ts-node src/index.ts auto eval --limit 5    # score the prompt against past cuts
npx ts-node src/index.ts drafts                 # drafts are sermons with published_at = null
npx ts-node src/index.ts approve <id>           # publish a draft + regenerate the feed
npx ts-node src/index.ts reject <id>            # delete a draft and its audio

npm test                                        # vitest, single run
npm run lint                                    # tsc over src and tests
npx prisma migrate deploy                       # apply migrations
docker build -t sermon-cli .                    # image for scheduled `auto` runs (context: sermon-cli/)
```

## Database

Core models: Church → Speakers, Series (with cover art) → Sermons ← Books, plus PodcastFeed. `feed setup` creates the Church on an empty database. New speakers and series can be created inline during `publish`, or by `auto` as `new:<name>`. The feed includes only published sermons.

## Sunday automation

`auto` finds the latest Sunday's streams on `YOUTUBE_CHANNEL_ID`, waits for YouTube processing and captions, asks the LLM chosen by `SERMON_LLM_BACKEND` (`claude` = `claude -p` with no tools; `ollama` = local model) for segments and metadata, and saves a draft, then notifies (Home Assistant or the log). The cutting rules and prompt are in `sermon-cli/src/services/sermon-analyzer.ts`; the church name in the system prompt comes from the database, worked examples from `SERMON_WORKED_EXAMPLES`. Rerun `auto eval` after changing the prompt or rules.

## Gotchas

- `chalk`, `ora` and `inquirer` are pinned to their last CommonJS majors (newer ones are ESM-only).
- `prisma migrate dev` can hang against a remote database (shadow database permissions): write migration SQL by hand in `prisma/migrations/<timestamp>_<name>/migration.sql` and apply with `prisma migrate deploy`.
- Quote YouTube URLs in zsh (`'...?v=...'`) or `?` is treated as a glob.
- Some YouTube streams never get auto-captions; `auto` can't cut those, so they're published by hand.
- Renaming the podcast-proxy Worker or changing `S3_PUBLIC_URL` changes the feed's address, which breaks existing Spotify/Apple subscriptions.
- launchd-started binaries on macOS need Local Network permission to reach the LAN, and launchd skips jobs during background wakes of a sleeping Mac.
