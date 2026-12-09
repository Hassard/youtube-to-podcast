import { z } from "zod";

const TIME_RE = /^\d{2}:\d{2}:\d{2}$/;

export function parseTime(value: string): number {
  const [h, m, s] = value.split(":").map(Number);
  return h * 3600 + m * 60 + s;
}

export function formatTime(totalSeconds: number): string {
  const t = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
}

const segmentSchema = z
  .object({
    start: z.string().regex(TIME_RE, "Must be HH:MM:SS"),
    end: z.string().regex(TIME_RE, "Must be HH:MM:SS"),
  })
  .refine((s) => parseTime(s.start) < parseTime(s.end), {
    message: "Segment start must be before end",
  });

const YOUTUBE_HOST_RE = /^(www\.)?youtube\.com$|^youtu\.be$/;

export const youtubeUrlSchema = z
  .string()
  .url("Must be a valid URL")
  .refine(
    (url) => {
      try {
        return YOUTUBE_HOST_RE.test(new URL(url).hostname);
      } catch {
        return false;
      }
    },
    { message: "Must be a YouTube URL (youtube.com or youtu.be)" }
  );

export const segmentsSchema = z.array(segmentSchema).min(1);

export const publishInputSchema = z.object({
  url: youtubeUrlSchema,
  segments: z.array(segmentSchema).optional(),
  title: z.string().min(1).max(200),
  speaker: z.string().min(1).max(200),
  series: z.string().min(1).max(200),
  passage: z.string().min(1).max(100),
  date: z.string().date("Must be a valid date (YYYY-MM-DD)"),
  image: z.string().optional(),
  summary: z.string().max(2000).optional(),
});

export type PublishInput = z.infer<typeof publishInputSchema>;
export type Segment = z.infer<typeof segmentSchema>;
