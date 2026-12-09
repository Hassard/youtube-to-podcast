# sermon-cli

The command-line tool that publishes sermons from YouTube (or local files) to a podcast feed. It downloads the audio with yt-dlp, cuts it with ffmpeg, tags it with ID3 metadata, uploads it to Cloudflare R2, records it in PostgreSQL and regenerates the RSS feed.

This is the reference: every command, setting and way of running it. For an introduction and first-time setup, start with the [main README](../README.md).

- [Requirements](#requirements)
- [Settings](#settings)
- [Commands](#commands)
- [Sunday automation](#sunday-automation)
- [Running on a schedule](#running-on-a-schedule)
- [Cover art](#cover-art)
- [Development](#development)

## Requirements

- Node.js 20+ (the Docker image uses 22)
- `yt-dlp` and `ffmpeg` (`brew install yt-dlp ffmpeg`)
- A PostgreSQL 13+ database and an R2 bucket ([choosing them](../README.md#choosing-where-things-run))
- For `auto`: `deno` (`brew install deno`; yt-dlp uses it for YouTube) and either the `claude` CLI, logged in, or Ollama with the model pulled

```bash
npm install
npx prisma generate           # build the database client (again after schema changes)
cp .env.example .env          # then fill it in
npx prisma migrate deploy     # create or update the tables
npx ts-node src/index.ts feed setup
```

## Settings

All settings come from `.env` in this directory (or from the environment, which takes precedence). [`.env.example`](.env.example) has comments for each one.

| Setting | Required | Default | What it's for |
|---|---|---|---|
| `DATABASE_URL` | yes | | PostgreSQL connection string. Percent-encode special characters in the password. |
| `S3_ENDPOINT` | yes | | R2's S3 endpoint, `https://<account-id>.r2.cloudflarestorage.com` |
| `S3_REGION` | | `auto` | |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | yes | | An R2 API token with Object Read & Write on the bucket |
| `S3_BUCKET` | yes | | Bucket name |
| `S3_PUBLIC_URL` | yes | | Public address of the bucket (Worker or custom domain). The feed is `$S3_PUBLIC_URL/feed.xml`. |
| `OP3_ENABLED` | | `false` | `true` routes episode downloads through [OP3](https://op3.dev) for open download statistics |
| `YOUTUBE_CHANNEL_ID` | for `auto` | | Channel to look for Sunday's streams on (`UC…`) |
| `SERMON_LLM_BACKEND` | | `claude` | `claude` or `ollama` |
| `SERMON_ANALYZER_MODEL` | | | `claude` only: passed to `claude --model` |
| `OLLAMA_URL` | | `http://localhost:11434` | |
| `OLLAMA_MODEL` | | `qwen4` | Any model you've pulled with a 64k+ context |
| `OLLAMA_THINK` | | `on` | Thinking mode for models that support it |
| `CLAUDE_CODE_OAUTH_TOKEN` | in containers | | From `claude setup-token`; read by the `claude` CLI |
| `SERMON_WORKED_EXAMPLES` | | (none) | Comma-separated sermon IDs used as worked examples in the prompt |
| `SERMON_EVAL_CORRECTIONS` | | `eval-corrections.json` | Expected cuts for `auto eval` |
| `SERMON_CACHE_DIR` | | system temp dir | Caption cache for `auto` |
| `HA_URL`, `HA_TOKEN`, `HA_NOTIFY_SERVICE` | | | Home Assistant push notifications (e.g. `http://homeassistant.local:8123`, a long-lived token, `mobile_app_<phone>`) |
| `TZ` | | system | Environment only. Sermon dates are read in local time |
| `FINAL_ATTEMPT_WEEKDAY`, `FINAL_ATTEMPT_HOUR` | | `1`, `09` | Environment only, read by `run-auto.sh` and the image's entrypoint: when a scheduled run is the last one (1 = Monday) |

## Commands

Run each with `npx ts-node src/index.ts <command>`, or after `npm run build`, with `node dist/index.js <command>`. Add `--help` to any command for its options.

### publish

```bash
npx ts-node src/index.ts publish
```

Asks for the source, the segments to keep, title, speaker, series, passage, date and description. You can create a new speaker or series from the list. Or pass everything as flags:

```bash
npx ts-node src/index.ts publish \
  --url 'https://www.youtube.com/watch?v=VIDEO_ID' \
  --segments "00:20:58-00:22:56,00:48:58-01:13:34" \
  --title "Grace and Peace" \
  --speaker "Jane Smith" \
  --series "Ephesians" \
  --passage "Ephesians 1:1-2" \
  --date "2026-11-15 11:00:00" \
  --summary "Paul opens his letter with a greeting that holds the whole gospel."
```

- `--file <path>` publishes a local audio or video file instead of `--url`.
- `--segments` is optional; without it the whole recording is used. Segments are joined in order into one episode.
- `--date` is when the sermon was preached (default: now). The feed is ordered by it, so use it to backfill older sermons.

The pipeline: download → cut → validate (ffprobe) → ID3 tag → upload → save → regenerate the feed.

### republish

```bash
npx ts-node src/index.ts republish                 # pick a sermon from a list
npx ts-node src/index.ts republish --id 12 --segments "00:36:44-01:02:00"
npx ts-node src/index.ts republish --id 12 --title "New title" --summary "..." --date 2026-03-16
```

Re-cuts the audio (from the original video, or a new `--url`) and/or changes the details. Omit `--url` and `--segments` to keep the existing audio.

### list, series, feed

```bash
npx ts-node src/index.ts list sermons             # also: list speakers, list series
npx ts-node src/index.ts series update-image      # add or replace a series' cover art
npx ts-node src/index.ts feed setup               # first time, or to change title, description, art
npx ts-node src/index.ts feed generate            # rebuild and upload the feed
npx ts-node src/index.ts feed validate            # check the published feed for required tags
```

Run `feed generate` after editing the database by hand.

### drafts, approve, reject

```bash
npx ts-node src/index.ts drafts                   # sermons saved by `auto`, not yet in the feed
npx ts-node src/index.ts approve 43               # publish draft #43 and regenerate the feed
npx ts-node src/index.ts approve 43 --title "..." --summary "..." --passage "Romans 5:1-5"
npx ts-node src/index.ts reject 43                # delete the draft and its audio (-y to skip the question)
```

To fix a draft's cuts, run `republish --id 43 --segments ...`, then `approve 43`.

## Sunday automation

```bash
npx ts-node src/index.ts auto --dry-run                       # find Sunday's streams; print the analysis only
npx ts-node src/index.ts auto --url '<youtube-url>' --dry-run # one video
npx ts-node src/index.ts auto --url '<youtube-url>'           # create a real draft
```

For each of the most recent Sunday's streams on `YOUTUBE_CHANNEL_ID`, `auto`:

1. Skips it if a sermon with that video already exists, so repeated runs finish in seconds.
2. Checks that YouTube has processed it and added automatic captions. If not, it's "not ready" and a later run tries again. With `--final-attempt` (the last scheduled run), it notifies you why.
3. Sends the captions, cutting rules, worked examples, speakers, series and recent episodes to the LLM. The reply is validated (times within the video, segments in order, known speaker and series or `new:<name>`). An invalid reply is retried once with the error.
4. Merges segments less than a minute apart, then runs the normal publish pipeline but saves a **draft** (`published_at` empty).
5. Sends a notification: the draft's details, the model's confidence and notes, and a link to the audio.

New speakers and series the model suggests (`new:<name>`) are created when the draft is saved and flagged in the notification. A new series has no cover art until you run `series update-image`.

Failures notify you once per problem per Sunday, not every hour: a different error notifies straight away. The state is kept in the bucket at `automation/failure-state.json`, and holds only hashes.

### The prompt

The cutting rules, the reply format and the system prompt are in [`src/services/sermon-analyzer.ts`](src/services/sermon-analyzer.ts). The church's name in the system prompt comes from the database. Change `CUTTING_RULES` to match your services, and list a few typical past sermons in `SERMON_WORKED_EXAMPLES`. For each one, the prompt shows a minute of captions either side of every cut.

### auto eval

Scores the analyzer against your past cuts without changing anything:

```bash
npx ts-node src/index.ts auto eval --limit 5                   # the 5 most recent scorable sermons
npx ts-node src/index.ts auto eval                             # all of them
npx ts-node src/index.ts auto eval --ids 37,29
npx ts-node src/index.ts auto eval --backend ollama --model qwen4 --think off --label qwen-nothink
npx ts-node src/scripts/compare-evals.ts .eval-cache/results/<a>.json .eval-cache/results/<b>.json
```

It prints each sermon's cut errors and a summary: the share of cut points within ±15 s and ±60 s, the worst cuts, and how well confidence matched accuracy. Sermons used as worked examples and videos without captions are skipped. Captions and results are cached in `.eval-cache/` (gitignored). With `claude`, each sermon is one or two requests on your subscription.

If a published cut doesn't follow your rules (an early mistake, an unusual service), put the cut you'd expect in `eval-corrections.json` (copy [`eval-corrections.example.json`](eval-corrections.example.json)) so the eval doesn't reward copying it.

## Running on a schedule

Run `auto` hourly from Sunday 14:00 to Monday 09:00, or whatever window suits when your streams finish and YouTube captions them. **Use one scheduler only**, or a stream can be drafted twice.

### macOS (launchd)

[`ops/macos/`](ops/macos/) installs per-user LaunchAgents:

| Agent | What it does |
|---|---|
| `sermon-auto` | Runs [`run-auto.sh`](ops/macos/run-auto.sh) hourly, Sunday 14:00 to Monday 09:00 in the Mac's local time |
| `sermon-db-tunnel` (optional) | `kubectl port-forward` to PostgreSQL in Kubernetes, on `127.0.0.1:5433`, restarted if it drops |

```bash
ops/macos/install.sh auto                 # just the schedule
ops/macos/install.sh db-tunnel auto       # plus the tunnel (SERMON_K8S_NAMESPACE, SERMON_K8S_SERVICE, SERMON_DB_TUNNEL_PORT)
ops/macos/uninstall.sh auto db-tunnel

launchctl print gui/$(id -u)/local.sermons-archive.sermon-auto       # status
launchctl kickstart gui/$(id -u)/local.sermons-archive.sermon-auto   # run once now
tail -f ~/Library/Logs/sermons/auto.log
```

Labels start with `SERMON_LABEL_PREFIX` (default `local.sermons-archive`); use the same value for `uninstall.sh`. To change the times, edit `StartCalendarInterval` in `sermon-auto.plist` and run `install.sh auto` again.

`run-auto.sh` updates yt-dlp, then waits up to five minutes for a local database (when `DATABASE_URL` points at localhost) and for Ollama (when that's the backend). It adds `--final-attempt` on the last run, then runs `auto`.

Things that will catch you out on a Mac:

- **Sleep.** launchd doesn't run the job during the short background wakes of a sleeping Mac. Turn system sleep off (`sudo pmset sleep 0`, or Energy settings). `install.sh auto` also schedules a full wake every Sunday at 13:55 (`SERMON_WAKE_TIME`, check with `pmset -g sched`). Don't use **Apple menu → Sleep** on a Sunday.
- **Reboots.** With FileVault on, nothing runs until someone logs in.
- **Local Network permission.** On recent macOS, programs started by launchd (`node`, `kubectl`) need permission to reach other machines on your network, for example Home Assistant or a home cluster. Allow them in System Settings → Privacy & Security → Local Network, otherwise you get `no route to host`.
- **Memory.** With `ollama` and thinking on, Legacurry's model uses about 42 GB while loaded, and a run takes about five minutes.

### Docker and cron

The [Dockerfile](Dockerfile) builds an image with ffmpeg, yt-dlp (updated on every start), deno and the Claude CLI. Its entrypoint runs `auto` with any arguments you pass.

```bash
docker build -t sermon-cli .                                   # from this directory
docker buildx build --platform linux/amd64 -t <registry>/sermon-cli:<tag> --push .   # for another machine
```

Put the settings in a file such as `/etc/sermon-cli.env` (`KEY=value` lines without quotes). Add `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` for the `claude` backend, or an `OLLAMA_URL` the container can reach for `ollama`. The image's timezone is `Europe/London`; set `TZ` if you're elsewhere. Then, in `crontab -e`:

```cron
# Hourly from Sunday 14:00 to Monday 09:00 (the cron daemon's local time)
0 14-23 * * 0  docker run --rm --env-file /etc/sermon-cli.env sermon-cli >> /var/log/sermon-cli.log 2>&1
0 0-9   * * 1  docker run --rm --env-file /etc/sermon-cli.env sermon-cli >> /var/log/sermon-cli.log 2>&1
```

Try it first with `docker run --rm --env-file /etc/sermon-cli.env sermon-cli --dry-run`.

### Kubernetes

[`ops/kubernetes/cronjob.example.yaml`](ops/kubernetes/cronjob.example.yaml) runs the same image as two CronJobs, Sunday and Monday. Create the Secret it reads by hand, and keep it out of Git:

```bash
claude setup-token     # on a machine where you're logged in to Claude: prints a long-lived token

# Percent-encode the database password for DATABASE_URL:
python3 -c 'import getpass, urllib.parse; print(urllib.parse.quote(getpass.getpass(), safe=""))'

kubectl create secret generic sermon-automation -n sermons \
  --from-literal=DATABASE_URL='postgresql://<user>:<encoded password>@<postgres-service>:5432/<database>' \
  --from-literal=S3_ENDPOINT='https://<account-id>.r2.cloudflarestorage.com' \
  --from-literal=S3_ACCESS_KEY_ID='...' \
  --from-literal=S3_SECRET_ACCESS_KEY='...' \
  --from-literal=S3_BUCKET='...' \
  --from-literal=S3_PUBLIC_URL='https://...' \
  --from-literal=YOUTUBE_CHANNEL_ID='UC...' \
  --from-literal=SERMON_WORKED_EXAMPLES='12,15,19' \
  --from-literal=CLAUDE_CODE_OAUTH_TOKEN='...' \
  --from-literal=HA_URL='http://...' \
  --from-literal=HA_TOKEN='...' \
  --from-literal=HA_NOTIFY_SERVICE='mobile_app_...'
```

Test a run without waiting for Sunday:

```bash
kubectl create job --from=cronjob/sermon-automation-sunday test-run -n sermons
kubectl logs -n sermons -f job/test-run
kubectl delete job test-run -n sermons
```

Test the database password from a Job like this, not through `kubectl port-forward`: PostgreSQL may trust port-forwarded connections, so a wrong password can work there.

## Cover art

- **Podcast art** (required by Apple): set in `feed setup`; run it again to replace it.
- **Series art:** the first time you publish to a series without art, you're asked for an image. It's used for every episode in that series. Replace it with `series update-image`. Episodes in a series without art use the podcast art.

Apple requires square JPEG or PNG images of 1400–3000 px. The tool checks only that an image is at most 10 MB, so check the rest yourself. Episode audio may be up to 100 MB, about 100 minutes at 128 kbps.

## Development

```bash
npm test             # unit tests (vitest), once
npm run test:watch   # re-run on change
npm run lint         # type-check, tests included
npm run build        # compile to dist/
```

```
prisma/
├── schema.prisma            # Church → Speakers, Series → Sermons ← Books; PodcastFeed
└── migrations/              # applied with `prisma migrate deploy`
src/
├── index.ts                 # CLI entry point (Commander)
├── commands/
│   ├── publish.ts           # publish
│   ├── republish.ts         # re-cut or correct an existing sermon
│   ├── list.ts              # list speakers / series / sermons
│   ├── series.ts            # series update-image
│   ├── feed.ts              # feed generate / validate / setup
│   ├── auto.ts              # Sunday automation: draft the latest streams
│   ├── auto-eval.ts         # score the analyzer against past cuts
│   └── drafts.ts            # drafts / approve / reject
├── services/
│   ├── audio-extractor.ts   # yt-dlp + ffmpeg
│   ├── validator.ts         # ffprobe checks
│   ├── metadata.ts          # ID3 tags
│   ├── storage.ts           # S3/R2 uploads
│   ├── rss.ts               # the RSS feed
│   ├── publish-pipeline.ts  # extract → upload → save (publish and auto)
│   ├── youtube.ts           # stream lookup, video info, captions
│   ├── sermon-analyzer.ts   # prompt, cutting rules, reply validation
│   ├── llm-backend.ts       # choose claude or ollama
│   ├── ollama.ts            # Ollama chat API client
│   ├── eval-scoring.ts      # cut-point scoring
│   ├── eval-corrections.ts  # loads eval-corrections.json
│   ├── failure-dedupe.ts    # one notification per problem
│   └── notify.ts            # Home Assistant notifications
├── config/env.ts            # settings, validated with zod
├── db/client.ts             # Prisma client
└── utils/                   # input validation; run commands without a shell
```

See [CONTRIBUTING.md](../CONTRIBUTING.md) for database migrations and the pinned dependencies.
