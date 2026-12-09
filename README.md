# Sermons Archive

**Turn your church's YouTube livestream into a sermon podcast on Spotify and Apple Podcasts, without paying for podcast hosting.**

[![CI](https://github.com/hassard/youtube-to-podcast/actions/workflows/ci.yml/badge.svg)](https://github.com/hassard/youtube-to-podcast/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Node 20+](https://img.shields.io/badge/node-20%2B-brightgreen)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6)

Sermons Archive is a command-line tool. Give it a recorded service on YouTube and it cuts out the Bible reading and the sermon, tags the MP3, uploads it, and publishes it as a podcast episode. The podcast is an ordinary RSS feed in storage you control, so there's no monthly fee to a podcast host and nobody else's branding on your episodes.

It's optional, but it can also do the Sunday job for you: it finds the afternoon's stream, has an AI model read the captions and pick the cut points, and leaves a **draft** for you to check and approve on Monday.

It was built for [**Legacurry Presbyterian Church**](https://legacurry.church) in Northern Ireland, which publishes every Sunday with it, and it's shared so that other congregations can use it and adapt it.

```mermaid
flowchart LR
    A[YouTube<br/>service recording] --> B[Cut the reading<br/>and sermon]
    B --> C[Tag the MP3<br/>title, speaker, art]
    C --> D[Upload to<br/>Cloudflare R2]
    D --> E[Update the<br/>RSS feed]
    E --> F[Spotify]
    E --> G[Apple Podcasts]
    E --> H[Any podcast app]
```

## Contents

- [What it does](#what-it-does)
- [What you need](#what-you-need)
- [Choosing where things run](#choosing-where-things-run)
- [Setup](#setup)
- [Everyday use](#everyday-use)
- [Sunday automation (optional)](#sunday-automation-optional)
- [How Legacurry runs it](#how-legacurry-runs-it)
- [Troubleshooting](#troubleshooting)
- [Repository layout](#repository-layout)
- [Contributing, security and licence](#contributing-security-and-licence)

## What it does

- **Publishes a sermon from a YouTube link** (or a local audio or video file). You give the start and end times of each part to keep. It downloads, cuts, checks, tags and uploads the audio, then updates the feed.
- **Keeps a catalogue** of speakers, series (each with its own cover art), Bible passages and dates in PostgreSQL. Podcast apps show all of it.
- **Fixes mistakes.** `republish` re-cuts the audio or corrects the details of an episode that's already out.
- **Drafts Sunday's sermon for you** (optional). See [Sunday automation](#sunday-automation-optional).
- **Checks the feed** for the tags Apple and Spotify require.

Publishing a sermon by hand looks like this:

```text
$ npx ts-node src/index.ts publish

? Audio source: YouTube
? YouTube URL: https://www.youtube.com/watch?v=VIDEO_ID
? Extract specific segments? Yes
? Segments (HH:MM:SS-HH:MM:SS, comma-separated): 00:20:58-00:22:56,00:48:58-01:13:34
? Sermon title: Grace and Peace
? Speaker: Jane Smith
? Series: Ephesians
? Bible passage (e.g. John 3:16-21): Ephesians 1:1-2
? Sermon date and time (YYYY-MM-DD HH:MM:SS): 2026-11-15 11:00:00
? Episode description: Paul opens his letter with a greeting that holds the whole gospel.
? Proceed? Yes

✔ Audio extracted (26:34)
✔ Audio validated
✔ Metadata written
✔ Uploaded to R2
✔ Saved to database
✔ Feed updated

Published successfully!
```

(An illustration: the exact wording of the prompts may differ slightly.)

## What you need

| You need | Used for | Cost |
|---|---|---|
| A Mac or Linux computer with Node.js 20+, `yt-dlp` and `ffmpeg` | Running the tool | Free |
| A PostgreSQL database | The catalogue of sermons, speakers and series | Free options below |
| A Cloudflare account with an R2 bucket | Storing the audio, cover art and feed | Free for most churches (see below) |
| Square cover art, 1400–3000 px, JPEG or PNG | Required by Apple Podcasts | — |
| Services streamed or uploaded to YouTube | The audio source (a local file also works) | — |
| *Optional:* a Claude subscription, or a Mac with plenty of memory for a local model | Sunday automation | See [choosing an LLM](#choosing-an-llm) |

You should be comfortable typing commands into a terminal. You don't need Kubernetes, a server or a domain name.

## Choosing where things run

Each part runs wherever suits you. Here's what each part needs, the options, and what we recommend.

### The database: your choice

The tool needs any PostgreSQL database (version 13 or newer) it can reach. It holds only text: titles, names, dates and file addresses, a few megabytes even after years of sermons. Pick whatever you can keep running and backed up:

| Option | Good for | Notes |
|---|---|---|
| **Hosted, free tier**: [Neon](https://neon.com) or [Supabase](https://supabase.com) | Most churches | Nothing to run or patch; reachable from any computer, so more than one person can publish. Use the *direct* connection string, not the pooled one. Free tiers may pause an idle database, which simply wakes on the next connection. |
| **Docker on your own computer** | Trying it out, or one person publishing from one machine | One command (below). Back up the Docker volume: it is the catalogue. |
| **A managed database** from your cloud provider | Churches that already have one | Any PostgreSQL works. |
| **Your own server or home lab** | People who already run one | This is what Legacurry does (PostgreSQL in a small Kubernetes cluster, [described below](#how-legacurry-runs-it)). It's the most work and isn't needed. |

> The audio itself isn't in the database. If you lost the database, the episodes and feed would still be in R2, but you'd have to re-enter the catalogue. So back it up whichever option you choose. Hosted providers do this for you.

### Storage: Cloudflare R2, recommended

The audio, cover art and the feed itself live in an S3-compatible bucket. We recommend **[Cloudflare R2](https://developers.cloudflare.com/r2/)**, and it's the only storage we've tested:

- **No charge for downloads.** Most storage providers charge each time someone downloads an episode, so a popular sermon costs money. R2 [doesn't charge for egress](https://developers.cloudflare.com/r2/pricing/).
- **A generous free tier.** At the time of writing it includes **10 GB of storage**, 1 million write operations and 10 million read operations each month. Beyond that, storage is $0.015 per GB per month. Check [the pricing page](https://developers.cloudflare.com/r2/pricing/) for current figures.
- **Room for years of sermons in 10 GB.** Episodes are 128 kbps MP3, about 1 MB a minute. Legacurry's first 39 episodes average 27 minutes and 26 MB, about 1 GB in all. At that rate 10 GB holds roughly **380 episodes, or about seven years of weekly sermons**, before the first cent is due. A podcast's listeners rarely come near 10 million reads a month.

Other S3-compatible storage (Backblaze B2, AWS S3, MinIO) should work through the `S3_*` settings, but hasn't been tested. Expect download fees on most of them.

### The feed's public address

Listeners and podcast apps need a public web address for the bucket. Use one of these:

- **The included Worker** ([`podcast-proxy/`](podcast-proxy/)), recommended if you don't have a domain on Cloudflare. It's a few lines of code that serve the bucket at `https://<name>.<your-subdomain>.workers.dev`, with the headers podcast apps expect, such as range requests for seeking. Cloudflare's free Workers plan allows 100,000 requests a day, far more than a church podcast needs. This is what Legacurry uses.
- **A custom domain on the bucket** (for example `podcast.yourchurch.org`), if your church's domain is on Cloudflare.

Don't use the bucket's built-in `r2.dev` address. Cloudflare rate-limits it and describes it as for development only, and Spotify couldn't read Legacurry's feed from it.

> **Choose the address once.** Spotify and Apple remember the feed's address, so changing it later means asking both to move your show. In particular, don't rename the Worker after you've submitted the feed.

### Where to run the publishing tool

`publish`, `approve` and the other commands run on any computer with the tools installed: your own laptop is fine. Only the optional Sunday automation needs a machine that's on at a set time; see [Scheduling it](#scheduling-it).

## Setup

### 1. Install the tools

```bash
# macOS (Homebrew)
brew install node yt-dlp ffmpeg

# Debian / Ubuntu
sudo apt install nodejs npm ffmpeg pipx && pipx install yt-dlp
```

Keep `yt-dlp` up to date (`brew upgrade yt-dlp` or `pipx upgrade yt-dlp`). YouTube changes often, and old versions stop working.

### 2. Get the code

```bash
git clone https://github.com/hassard/youtube-to-podcast.git
cd youtube-to-podcast/sermon-cli
npm install
npx prisma generate      # build the database client
cp .env.example .env
```

All the settings live in `.env`, which is never committed. [`.env.example`](sermon-cli/.env.example) explains each one.

### 3. Create the database

Pick an option from [the database section](#the-database-your-choice). For example:

- **Hosted (Neon or Supabase):** create a free project and paste its direct connection string into `DATABASE_URL` in `.env`.
- **Docker on this computer:**

  ```bash
  docker run -d --name sermons-db --restart unless-stopped \
    -e POSTGRES_USER=sermons -e POSTGRES_PASSWORD=choose-a-password -e POSTGRES_DB=sermons \
    -p 127.0.0.1:5432:5432 -v sermons-db:/var/lib/postgresql/data postgres:16
  ```

  ```bash
  DATABASE_URL="postgresql://sermons:choose-a-password@localhost:5432/sermons"
  ```

If the password has special characters (`@`, `:`, `/`, `#` and so on), percent-encode them in the URL. Then create the tables:

```bash
npx prisma migrate deploy
```

### 4. Create the bucket

1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com) (the free plan is enough) and open **R2 Object Storage**. Cloudflare may ask for a payment card before enabling R2, even on the free tier.
2. **Create bucket**, for example `my-church-sermons`.
3. **Manage API tokens → Create API token** with **Object Read & Write** on that bucket. Note the access key ID, the secret access key and the S3 endpoint (`https://<account-id>.r2.cloudflarestorage.com`).
4. Give the bucket a public address ([see above](#the-feeds-public-address)). For the Worker:

   ```bash
   cd ../podcast-proxy
   cp wrangler.example.toml wrangler.toml   # set name and bucket_name
   npx wrangler login
   npx wrangler deploy                      # prints https://<name>.<subdomain>.workers.dev
   cd ../sermon-cli
   ```

5. Fill in `.env`:

   ```bash
   S3_ENDPOINT="https://<account-id>.r2.cloudflarestorage.com"
   S3_ACCESS_KEY_ID="..."
   S3_SECRET_ACCESS_KEY="..."
   S3_BUCKET="my-church-sermons"
   S3_PUBLIC_URL="https://my-church-podcast.<subdomain>.workers.dev"
   ```

### 5. Set up the podcast

```bash
npx ts-node src/index.ts feed setup
```

It asks for your church's name, the podcast's title, description, author, contact email and category, and the cover art. Then it uploads the feed and prints its address (`S3_PUBLIC_URL/feed.xml`).

### 6. Publish your first sermon

```bash
npx ts-node src/index.ts publish
```

Open the feed address in a browser to see the episode, and run `npx ts-node src/index.ts feed validate` to check it.

### 7. Submit the feed (once)

- **Spotify:** add the feed at [Spotify for Creators](https://creators.spotify.com).
- **Apple Podcasts:** add it at [Apple Podcasts Connect](https://podcastsconnect.apple.com). The first review usually takes a day or two.

Both check the feed every few hours from then on, so new episodes appear without you doing anything. Most other podcast apps find shows through Apple's directory.

## Everyday use

Run these from `sermon-cli/`, after `npx ts-node src/index.ts`:

| Command | What it does |
|---|---|
| `publish` | Publish a sermon. Asks questions, or takes flags such as `--url`, `--segments`, `--title` |
| `republish` | Re-cut or correct an episode that's already published |
| `list sermons` · `list speakers` · `list series` | Show the catalogue |
| `series update-image` | Add or replace a series' cover art |
| `feed generate` | Rebuild the feed, for example after editing the database by hand |
| `feed validate` | Check the published feed for the tags Apple and Spotify need |
| `feed setup` | Change the podcast's title, description or cover art |
| `drafts` · `approve <id>` · `reject <id>` | Review what the Sunday automation produced |

New speakers and series can be created on the spot while publishing. Every flag and option is in [`sermon-cli/README.md`](sermon-cli/README.md).

## Sunday automation (optional)

`auto` does Sunday's publishing for you, up to the final check:

1. Finds the day's streams on your YouTube channel. Streams already in the catalogue are skipped, so the hourly runs after the first finish in seconds.
2. Waits until YouTube has processed each stream and added automatic captions. This can take several hours, so the job runs hourly from Sunday afternoon to Monday morning.
3. Gives the captions to an LLM with your cutting rules, examples of past cuts, your speakers and series, and recent episodes, so it can match their style. The LLM returns the cut points, title, Bible passage, description, speaker and series.
4. Cuts, tags and uploads the audio, and saves it as a **draft**. Drafts aren't in the feed.
5. Notifies you (Home Assistant push, or a line in the log), with any doubts the model had.

You then review it and publish:

```bash
npx ts-node src/index.ts drafts                 # what's waiting
npx ts-node src/index.ts approve 43             # publish draft #43 and update the feed
npx ts-node src/index.ts republish --id 43 --segments "00:20:58-00:22:56,00:48:58-01:13:34"   # fix the cuts first
npx ts-node src/index.ts reject 43              # throw it away
```

**Always listen to the start and end of a draft before approving it.** The model is good but not perfect, and its own confidence rating isn't reliable.

### Set it up

Add your channel to `.env` (the ID starting with `UC`, from [youtube.com/account_advanced](https://www.youtube.com/account_advanced) while signed in as the channel):

```bash
YOUTUBE_CHANNEL_ID="UC..."
```

You also need `deno` (`brew install deno`), which yt-dlp uses for YouTube, and one of the LLMs below. Then try it without saving anything:

```bash
npx ts-node src/index.ts auto --dry-run                                         # last Sunday's streams
npx ts-node src/index.ts auto --url 'https://www.youtube.com/watch?v=...' --dry-run   # one video
```

YouTube doesn't add captions to every stream. When it doesn't, `auto` tells you, and you publish that one by hand.

### Choosing an LLM

Set `SERMON_LLM_BACKEND` in `.env`:

| | `claude` (default) | `ollama` |
|---|---|---|
| What | The [Claude Code](https://claude.com/claude-code) CLI (`claude -p`), with no tools | A model running locally through [Ollama](https://ollama.com) |
| Needs | A Claude subscription, logged in with `claude` on the machine. In a container, a token from `claude setup-token` | A machine with lots of memory: Legacurry's setup uses about 42 GB with a 64k-token context |
| Privacy | Captions go to Anthropic | Nothing leaves your machine |
| Speed | Quick | About five minutes a service on an Apple-silicon Mac, with thinking on |

Compare them on your own services with `auto eval --backend claude` and `auto eval --backend ollama`. A service's captions plus the examples come to 45–52 thousand tokens, so a local model needs a context window of at least 64k. If a prompt doesn't fit, `auto` stops with an error rather than quietly cutting the transcript short.

### Make it yours

The cutting rules were written for Legacurry's order of service. Before relying on the automation:

1. **Read `CUTTING_RULES`** in [`sermon-cli/src/services/sermon-analyzer.ts`](sermon-cli/src/services/sermon-analyzer.ts). It says what to keep (the reading, the sermon with its closing prayer, mission reports) and what to drop (hymns, the children's talk, notices, the offering, intercessions). Change it to match how your services run.
2. **Publish a few sermons by hand**, then list three or four typical ones that have captions in `SERMON_WORKED_EXAMPLES` (for example `"12,15,19"`). Their cuts are shown to the model as examples, and that improves the results more than anything else.
3. **Measure it.** `auto eval` runs the analysis on your past sermons and scores its cuts against yours, without changing anything:

   ```bash
   npx ts-node src/index.ts auto eval --limit 5
   ```

   It reports how many cut points land within 15 and 60 seconds of yours. If a past episode was cut unusually, list the cut you'd expect in `eval-corrections.json` ([example](sermon-cli/eval-corrections.example.json)) so the score isn't skewed by one-offs.

### Scheduling it

Run `auto` every hour from Sunday afternoon to Monday morning, on a machine that's on then. Runs with nothing to do finish in seconds. On the last run (Monday 09:00, or `FINAL_ATTEMPT_WEEKDAY`/`FINAL_ATTEMPT_HOUR`), a stream that still isn't ready triggers a notification. Never schedule it in two places at once, or a stream can be drafted twice.

- **A Mac (launchd):** [`sermon-cli/ops/macos/`](sermon-cli/ops/macos/) has an installer for the hourly job. It also schedules a wake for Sunday afternoon and can add a tunnel to a database in Kubernetes. This is how Legacurry runs it.
- **Linux with Docker and cron:** build the image and add two cron lines. See [Docker and cron](sermon-cli/README.md#docker-and-cron).
- **Kubernetes:** a CronJob running the same image. There's an example in [`sermon-cli/ops/kubernetes/`](sermon-cli/ops/kubernetes/).
- **By hand:** run `auto` on Monday morning. That works too.

### Notifications

If you use [Home Assistant](https://www.home-assistant.io), set `HA_URL`, `HA_TOKEN` and `HA_NOTIFY_SERVICE`. Each draft then arrives as a push notification on your phone, and tapping it plays the audio. Failures send one push per problem, not one an hour. Without these settings the same messages go to the job's log. No other notification service is built in, but [`notify.ts`](sermon-cli/src/services/notify.ts) is short if you want to add one.

## How Legacurry runs it

The table shows the choices one church made. None of them are required.

| Part | Legacurry's choice | Why |
|---|---|---|
| Database | PostgreSQL 16 in a small Kubernetes cluster at home, deployed with Argo CD, on NFS storage | The cluster was already there. A Mac reaches it through a `kubectl port-forward` tunnel kept alive by launchd (`ops/macos/`, `db-tunnel`). A free Neon database would do the same job. |
| Storage | Cloudflare R2 | Free at this size, and nothing to pay when episodes are downloaded |
| Public address | The `podcast-proxy` Worker on `workers.dev` | No domain needed, and Spotify can read it |
| Publishing | `sermon-cli` on a Mac | |
| Sunday automation | A Mac mini running `auto` hourly through launchd, with a local model in Ollama. Claude is a one-line switch away (`SERMON_LLM_BACKEND=claude`) | Keeps the captions local and uses hardware already there. Before that it ran as a Kubernetes CronJob using Claude, which is still kept, suspended, as a fallback |
| Notifications | Home Assistant push to a phone | Already in use at home |

Lessons learned:

- A Mac running the job must not be put to sleep from the Apple menu: launchd skips scheduled jobs during the brief background wakes. Turn system sleep off, and let `install.sh auto` schedule a Sunday wake as a safety net.
- After a reboot with FileVault, nothing runs until someone logs in.
- On recent macOS, programs started by launchd need **Local Network** permission (System Settings → Privacy & Security) to reach other machines on your network, such as Home Assistant or a home cluster. Without it they fail with `no route to host`.

## Troubleshooting

| Problem | Fix |
|---|---|
| `yt-dlp` errors such as "Sign in to confirm", "Requested format is not available" or HTTP 403 | Update yt-dlp. YouTube breaks old versions often; the scheduled scripts update it on every run. |
| HTTP 429 "Too Many Requests" from YouTube | `auto` backs off and retries. If it persists, wait an hour. |
| `auto` says a stream has no captions | YouTube didn't caption it. Publish that one by hand with `publish`. |
| `zsh: no matches found` with a YouTube link | Quote the link: `'https://www.youtube.com/watch?v=...'`. |
| Spotify can't read the feed | Use the Worker or a custom domain, not `r2.dev`. Check `feed validate`. |
| Apple rejects the cover art | It must be square, 1400–3000 px, JPEG or PNG, RGB. |
| `prisma migrate dev` hangs | Use `npx prisma migrate deploy`. Contributors write new migration SQL by hand (see [CONTRIBUTING](CONTRIBUTING.md)). |
| Draft has the wrong speaker or series | The model suggests new ones as `new:<name>`, which are created on save and flagged in the notification. Fix them with `republish` or in the database, and run `feed generate`. |

## Repository layout

| Folder | What it is |
|---|---|
| [`sermon-cli/`](sermon-cli/) | The publishing tool (TypeScript, Node.js): commands, Sunday automation, database schema, Dockerfile and scheduling examples |
| [`podcast-proxy/`](podcast-proxy/) | A Cloudflare Worker that serves the R2 bucket at a public address |

## Contributing, security and licence

- **Contributing:** issues and pull requests are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). If your church uses this, it'd be lovely to hear about it in an issue.
- **Security:** please report vulnerabilities privately; see [SECURITY.md](SECURITY.md).
- **Permissions:** only publish recordings your church has the right to distribute. Hymns and songs are cut out by default, partly because licences that cover streaming worship often don't cover podcasts. Check what your own licences allow.
- **Licence:** [MIT](LICENSE).
