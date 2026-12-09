import fs from "fs";
import path from "path";
import { getDb } from "../db/client";
import { extractAudio, extractFromFile } from "./audio-extractor";
import type { ProgressReporter } from "./audio-extractor";
import { validateAudioFile } from "./validator";
import { writeMetadata } from "./metadata";
import { uploadNewAudio } from "./storage";
import { generateAndUploadFeed } from "./rss";
import type { Segment } from "../utils/validation";

export type AudioSource =
  | { type: "youtube"; url: string }
  | { type: "file"; path: string };

export interface PublishPipelineInput {
  source: AudioSource;
  segments?: Segment[];
  title: string;
  speakerName: string;
  seriesName: string;
  passage: string;
  /** "YYYY-MM-DD HH:MM:SS", interpreted in the process's local time zone. */
  date: string;
  summary: string;
}

/**
 * Step-level progress on top of the extractor's spinner-style reporter.
 * The publish command wires this to ora; headless callers log or no-op.
 */
export interface PipelineReporter extends ProgressReporter {
  start(text: string): void;
  succeed(text: string): void;
}

export interface PublishPipelineResult {
  sermonId: number;
  audioUrl: string;
  durationSeconds: number;
  fileSizeBytes: number;
  /** Only set when the feed was regenerated (i.e. not a draft). */
  feedUrl: string | null;
}

export const noopReporter: PipelineReporter = {
  start: () => {},
  succeed: () => {},
  update: () => {},
  pause: () => {},
  resume: () => {},
};

export function formatMinutesSeconds(totalSeconds: number): string {
  return `${Math.floor(totalSeconds / 60)}m ${totalSeconds % 60}s`;
}

/**
 * Extract → validate → ID3 → R2 upload → book lookup → sermon row → feed.
 * With `draft: true` the sermon is saved with `published_at = null` and the
 * feed is left alone (generateFeed only includes published sermons).
 */
export async function runPublishPipeline(
  input: PublishPipelineInput,
  options: { draft: boolean; reporter?: PipelineReporter }
): Promise<PublishPipelineResult> {
  const reporter = options.reporter ?? noopReporter;
  const db = getDb();

  // Resolve DB references before the slow extraction so a typo fails fast.
  const speaker = await db.speaker.findFirst({ where: { name: input.speakerName } });
  const series = await db.series.findFirst({ where: { name: input.seriesName } });
  if (!speaker || !series) {
    throw new Error("Speaker or series not found in database");
  }
  const church = await db.church.findFirst();
  if (!church) {
    throw new Error("No church found in database");
  }

  // 1. Extract audio
  reporter.start(
    input.source.type === "youtube"
      ? "Downloading audio from YouTube..."
      : "Extracting audio from file..."
  );
  const extraction =
    input.source.type === "youtube"
      ? await extractAudio(input.source.url, input.segments, reporter)
      : await extractFromFile(input.source.path, input.segments, reporter);
  reporter.succeed(`Audio extracted (${formatMinutesSeconds(extraction.durationSeconds)})`);

  try {
    // 2. Validate
    reporter.start("Validating audio...");
    await validateAudioFile(extraction.filePath);
    reporter.succeed("Audio validated");

    // 3. Write ID3 metadata
    reporter.start("Writing metadata...");
    writeMetadata(extraction.filePath, {
      title: input.title,
      speaker: input.speakerName,
      series: input.seriesName,
      date: input.date,
      reference: input.passage,
      summary: input.summary,
    });
    reporter.succeed("Metadata written");

    // 4. Upload audio to R2
    reporter.start("Uploading to cloud storage...");
    const audioUrl = await uploadNewAudio(extraction.filePath, input.title, input.date);
    reporter.succeed("Uploaded to R2");

    // 5. Create sermon record
    reporter.start(options.draft ? "Saving draft to database..." : "Saving to database...");
    const bookName = input.passage.split(/\s+\d/)[0].trim();
    let book = await db.book.findFirst({ where: { name: bookName } });
    if (!book) {
      book = await db.book.create({ data: { name: bookName } });
    }

    const sermon = await db.sermon.create({
      data: {
        title: input.title,
        speaker_id: speaker.id,
        book_id: book.id,
        church_id: church.id,
        series_id: series.id,
        summary: input.summary,
        reference: input.passage,
        date: new Date(input.date),
        audio_url: audioUrl,
        audio_file_size: extraction.fileSizeBytes,
        duration: extraction.durationSeconds,
        image_url: series.image_url,
        youtube_url: input.source.type === "youtube" ? input.source.url : undefined,
        published_at: options.draft ? null : new Date(),
        segments: input.segments || undefined,
      },
    });
    reporter.succeed(options.draft ? "Draft saved to database" : "Saved to database");

    // 6. Regenerate RSS feed (drafts are excluded from the feed anyway)
    let feedUrl: string | null = null;
    if (!options.draft) {
      reporter.start("Updating podcast feed...");
      feedUrl = await generateAndUploadFeed();
      reporter.succeed("Feed updated");
    }

    return {
      sermonId: sermon.id,
      audioUrl,
      durationSeconds: extraction.durationSeconds,
      fileSizeBytes: extraction.fileSizeBytes,
      feedUrl,
    };
  } finally {
    fs.rmSync(path.dirname(extraction.filePath), { recursive: true, force: true });
  }
}
