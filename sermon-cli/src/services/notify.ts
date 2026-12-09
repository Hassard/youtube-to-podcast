import { formatTime, parseTime } from "../utils/validation";
import type { Segment } from "../utils/validation";
import type { Analysis } from "./sermon-analyzer";

export interface Notification {
  title: string;
  message: string;
  /** Opened when the notification is tapped. */
  url?: string;
}

export interface NotifyConfig {
  HA_URL?: string;
  HA_TOKEN?: string;
  HA_NOTIFY_SERVICE?: string;
}

const MAX_NOTES = 400;

/**
 * Sends a Home Assistant mobile-app notification, or logs it to the console
 * when HA isn't configured (local runs). Never throws: a failed notification
 * is logged so it can't mask the error being reported.
 */
export async function notify(n: Notification, config: NotifyConfig): Promise<void> {
  const { HA_URL, HA_TOKEN, HA_NOTIFY_SERVICE } = config;
  if (!HA_URL || !HA_TOKEN || !HA_NOTIFY_SERVICE) {
    console.log(`\n[notification] ${n.title}\n${n.message}${n.url ? `\n${n.url}` : ""}\n`);
    return;
  }

  const endpoint = `${HA_URL.replace(/\/+$/, "")}/api/services/notify/${HA_NOTIFY_SERVICE}`;
  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${HA_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildPayload(n)),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) {
      console.log(`[notification sent] ${n.title}`);
    } else {
      console.error(`Home Assistant notify failed: HTTP ${res.status} ${await res.text()}`);
    }
  } catch (e) {
    console.error(`Home Assistant notify failed: ${(e as Error).message}`);
  }
}

export function buildPayload(n: Notification): Record<string, unknown> {
  return {
    title: n.title,
    message: n.message,
    // `url` is the iOS tap action, `clickAction` the Android one.
    ...(n.url ? { data: { url: n.url, clickAction: n.url } } : {}),
  };
}

function segmentsLine(segments: Segment[]): string {
  return segments.map((s) => `${s.start}–${s.end}`).join(", ");
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function draftReadyNotification(opts: {
  sermonId: number;
  analysis: Analysis;
  speaker: string;
  series: string;
  createdSpeaker: boolean;
  createdSeries: boolean;
  durationSeconds: number;
  audioUrl: string;
}): Notification {
  const a = opts.analysis;
  const flags: string[] = [];
  if (opts.createdSpeaker) flags.push(`NEW speaker created: ${opts.speaker}`);
  if (opts.createdSeries) flags.push(`NEW series created: ${opts.series} (no cover art)`);

  const lines = [
    `${a.passage} · ${opts.speaker}`,
    `Series: ${opts.series}`,
    `Segments: ${segmentsLine(a.segments)}`,
    `Length: ${formatTime(opts.durationSeconds)} · Confidence: ${a.confidence}`,
    ...flags,
    ...(a.notes ? [`Notes: ${truncate(a.notes, MAX_NOTES)}`] : []),
    `Approve: sermon-cli approve ${opts.sermonId}`,
  ];
  return {
    title: `Sermon draft ready: ${a.title}`,
    message: lines.join("\n"),
    url: opts.audioUrl,
  };
}

export type NotReadyReason = "not-processed" | "no-captions";

export function notReadyNotification(opts: {
  reason: NotReadyReason;
  videoUrl: string;
  videoTitle: string;
}): Notification {
  const message =
    opts.reason === "no-captions"
      ? "YouTube has processed the stream but it has no auto-captions, so it can't be cut automatically. " +
        "Some streams never get them. Publish it manually with `sermon-cli publish`."
      : "YouTube still hasn't finished processing the stream after the last scheduled attempt. " +
        "Run `sermon-cli auto` again later, or publish it manually.";
  return {
    title: `Sermon not drafted: ${opts.reason === "no-captions" ? "no captions" : "stream not processed"}`,
    message: `${opts.videoTitle}\n${message}`,
    url: opts.videoUrl,
  };
}

export function failureNotification(opts: {
  step: string;
  error: string;
  videoUrl?: string;
}): Notification {
  return {
    title: `Sermon automation failed (${opts.step})`,
    message: truncate(opts.error, 600),
    url: opts.videoUrl,
  };
}

/** Total length of the segments, for display before extraction. */
export function segmentsDuration(segments: Segment[]): number {
  return segments.reduce((sum, s) => sum + parseTime(s.end) - parseTime(s.start), 0);
}
