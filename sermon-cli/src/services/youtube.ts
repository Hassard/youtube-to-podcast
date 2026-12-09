import fs from "fs";
import os from "os";
import path from "path";
import { runCommand } from "../utils/run-command";
import { formatTime } from "../utils/validation";

const LONDON_TZ = "Europe/London";
const YT_DLP_TIMEOUT = 5 * 60_000;

export interface StreamEntry {
  id: string;
  url: string;
  title: string;
}

export interface VideoInfo {
  id: string;
  url: string;
  title: string;
  description: string;
  /** Unix seconds; when the stream actually started. */
  releaseTimestamp: number | null;
  durationSeconds: number;
  liveStatus: string | null;
  /** YouTube has finished processing the stream into a normal VOD. */
  processed: boolean;
  hasCaptions: boolean;
}

export interface TranscriptLine {
  seconds: number;
  text: string;
}

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export function extractVideoId(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.hostname === "youtu.be") return u.pathname.slice(1) || null;
    if (u.searchParams.get("v")) return u.searchParams.get("v");
    const m = u.pathname.match(/^\/(?:live|shorts|embed)\/([\w-]+)/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function canonicalVideoUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`;
}

function londonParts(date: Date): Record<string, string> {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: LONDON_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  return Object.fromEntries(parts.map((p) => [p.type, p.value]));
}

/** "YYYY-MM-DD" for the given instant, in Europe/London. */
export function londonDate(date: Date): string {
  const p = londonParts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

/**
 * The most recent Sunday on or before `now`, as a London "YYYY-MM-DD".
 * The automation runs Sunday afternoon through Monday morning, so on a
 * Monday this is yesterday.
 */
export function mostRecentSundayLondon(now: Date): string {
  const today = londonDate(now);
  const [y, m, d] = today.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  utc.setUTCDate(utc.getUTCDate() - utc.getUTCDay()); // getUTCDay: Sunday = 0
  return utc.toISOString().slice(0, 10);
}

/**
 * Rounds a stream's release timestamp to the nearest 30 minutes and formats
 * it as "YYYY-MM-DD HH:MM:SS" London wall-clock time (10:54 UTC → 11:00:00).
 * London's UTC offset is always a whole hour, so rounding in UTC is equivalent.
 */
export function releaseTimestampToLondon(unixSeconds: number): string {
  const half = 30 * 60;
  const rounded = Math.round(unixSeconds / half) * half;
  const p = londonParts(new Date(rounded * 1000));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function parseVttTimestamp(value: string): number {
  const [hms, ms = "0"] = value.split(".");
  const parts = hms.split(":").map(Number);
  while (parts.length < 3) parts.unshift(0);
  const [h, m, s] = parts;
  return h * 3600 + m * 60 + s + Number(`0.${ms}`);
}

/**
 * Turns YouTube's rolling auto-caption VTT into one line per spoken caption
 * line. Each cue repeats the previous line above the new one, and every cue
 * is followed by a 10ms "hold" cue repeating it again — so a line is kept
 * only if it differs from the last line we emitted.
 */
export function condenseVtt(vtt: string): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let last = "";

  // Parse line by line rather than by blank-line-separated blocks: cue
  // payloads contain whitespace-only lines that some tools strip to empty.
  let start: number | null = null;
  for (const raw of vtt.split(/\r?\n/)) {
    if (raw.includes("-->")) {
      start = parseVttTimestamp(raw.split("-->")[0].trim());
      continue;
    }
    if (start === null) continue; // header
    const text = decodeEntities(raw.replace(/<[^>]+>/g, ""))
      .replace(/\s+/g, " ")
      .trim();
    if (!text || text === last) continue;
    lines.push({ seconds: Math.floor(start), text });
    last = text;
  }
  return lines;
}

export function formatTranscript(lines: TranscriptLine[]): string {
  return lines.map((l) => `[${formatTime(l.seconds)}] ${l.text}`).join("\n");
}

export function parseVideoInfo(json: Record<string, unknown>): VideoInfo {
  const formats = (json.formats as Array<Record<string, unknown>> | undefined) ?? [];
  const autoCaps = (json.automatic_captions as Record<string, unknown> | undefined) ?? {};
  const liveStatus = (json.live_status as string | undefined) ?? null;
  const id = String(json.id);

  // While live (or freshly ended) YouTube serves only DASH/HLS fragments.
  // Once processed there are plain https audio formats.
  const hasHttpsAudio = formats.some(
    (f) => f.protocol === "https" && f.acodec !== undefined && f.acodec !== "none"
  );
  const processed =
    liveStatus !== "is_live" &&
    liveStatus !== "is_upcoming" &&
    liveStatus !== "post_live" &&
    hasHttpsAudio;

  return {
    id,
    url: canonicalVideoUrl(id),
    title: String(json.title ?? ""),
    description: String(json.description ?? ""),
    releaseTimestamp:
      typeof json.release_timestamp === "number" ? json.release_timestamp : null,
    durationSeconds: typeof json.duration === "number" ? Math.round(json.duration) : 0,
    liveStatus,
    processed,
    hasCaptions: "en" in autoCaps || "en-orig" in autoCaps,
  };
}

/**
 * Prints only the fields parseVideoInfo reads, as two JSON lines. `-J` is
 * unusable just after a stream ends: each DASH format lists every 1s
 * fragment, so a 70-minute service is ~86 MB of JSON.
 */
export const VIDEO_INFO_PRINT_ARGS = [
  "-O",
  "%(.{id,title,description,release_timestamp,duration,live_status,automatic_captions})j",
  "-O",
  "%(formats.:.{protocol,acodec})j",
];

/** Rebuilds the info object parseVideoInfo expects from VIDEO_INFO_PRINT_ARGS output. */
export function parseVideoInfoPrint(stdout: string): Record<string, unknown> {
  const [meta, formats = ""] = stdout.trim().split("\n");
  let parsedFormats: unknown = [];
  try {
    parsedFormats = JSON.parse(formats);
  } catch {
    // yt-dlp prints "NA" when there are no formats
  }
  return {
    ...JSON.parse(meta),
    formats: Array.isArray(parsedFormats) ? parsedFormats : [],
  };
}

// ---------------------------------------------------------------------------
// yt-dlp wrappers
// ---------------------------------------------------------------------------

const RATE_LIMIT_DELAYS_MS = [30_000, 90_000];

/**
 * Retries when YouTube rate-limits (HTTP 429), which happens on bursts of
 * caption downloads. Other errors are thrown straight away.
 */
export async function withRateLimitRetry<T>(
  fn: () => Promise<T>,
  delaysMs: number[] = RATE_LIMIT_DELAYS_MS,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      const limited = /\b429\b|Too Many Requests/i.test((e as Error).message);
      if (!limited || attempt >= delaysMs.length) throw e;
      await sleep(delaysMs[attempt]);
    }
  }
}

function ytDlp(args: string[]) {
  return withRateLimitRetry(() => runCommand("yt-dlp", { args, timeout: YT_DLP_TIMEOUT }));
}

/** Newest entries on the channel's "Live" tab, newest first. */
export async function findRecentStreams(channelId: string, limit = 3): Promise<StreamEntry[]> {
  const { stdout } = await ytDlp([
    "--flat-playlist",
    "--playlist-end",
    String(limit),
    "-J",
    `https://www.youtube.com/channel/${channelId}/streams`,
  ]);
  const data = JSON.parse(stdout);
  return ((data.entries ?? []) as Array<{ id: string; title?: string }>).map((e) => ({
    id: e.id,
    url: canonicalVideoUrl(e.id),
    title: e.title ?? "",
  }));
}

export async function findLatestStream(channelId: string): Promise<StreamEntry | null> {
  return (await findRecentStreams(channelId, 1))[0] ?? null;
}

function cachePath(cacheDir: string | undefined, file: string): string | null {
  if (!cacheDir) return null;
  fs.mkdirSync(cacheDir, { recursive: true });
  return path.join(cacheDir, file);
}

export async function getVideoInfo(
  url: string,
  opts: { cacheDir?: string } = {}
): Promise<VideoInfo> {
  const id = extractVideoId(url);
  const cached = id ? cachePath(opts.cacheDir, `${id}.info.json`) : null;
  if (cached && fs.existsSync(cached)) {
    return JSON.parse(fs.readFileSync(cached, "utf-8"));
  }

  const { stdout } = await ytDlp(["--skip-download", "--no-playlist", ...VIDEO_INFO_PRINT_ARGS, url]);
  const info = parseVideoInfo(parseVideoInfoPrint(stdout));

  // Only cache once the video is final — a live stream's info will change.
  if (cached && info.processed) {
    fs.writeFileSync(cached, JSON.stringify(info, null, 2));
  }
  return info;
}

export async function getTranscript(
  url: string,
  opts: { cacheDir?: string } = {}
): Promise<TranscriptLine[]> {
  const id = extractVideoId(url);
  const cached = id ? cachePath(opts.cacheDir, `${id}.en.vtt`) : null;

  let vtt: string;
  if (cached && fs.existsSync(cached)) {
    vtt = fs.readFileSync(cached, "utf-8");
  } else {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "captions-"));
    try {
      await ytDlp([
          "--write-auto-subs",
          "--sub-langs",
          "en",
          "--sub-format",
          "vtt",
          "--skip-download",
          "--no-playlist",
          "-o",
          path.join(tmpDir, "captions"),
          url,
        ]);
      const file = fs.readdirSync(tmpDir).find((f) => f.endsWith(".vtt"));
      if (!file) {
        throw new Error("No English auto-captions available for this video yet");
      }
      vtt = fs.readFileSync(path.join(tmpDir, file), "utf-8");
      if (cached) fs.writeFileSync(cached, vtt);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return condenseVtt(vtt);
}
