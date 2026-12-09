import fs from "fs";
import os from "os";
import path from "path";
import { runCommand, runCommandInherit } from "../utils/run-command";
import type { Segment } from "../utils/validation";

export interface ExtractionResult {
  filePath: string;
  durationSeconds: number;
  fileSizeBytes: number;
}

// Decouples the extractor from the CLI's spinner library. The publish command
// wires these to ora; headless callers can pass noop implementations.
export interface ProgressReporter {
  update(text: string): void;
  pause(): void;
  resume(text: string): void;
}

export async function extractAudio(
  videoUrl: string,
  segments?: Segment[],
  progress?: ProgressReporter
): Promise<ExtractionResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sermon-"));

  try {
    const downloadedFile = path.join(tmpDir, "download.%(ext)s");

    // Pause the spinner so yt-dlp's progress bar can render on the TTY.
    progress?.pause();
    try {
      await runCommandInherit("yt-dlp", [
        "-f",
        "bestaudio",
        "--no-playlist",
        "-o",
        downloadedFile,
        videoUrl,
      ]);
    } finally {
      progress?.resume("Download complete, processing...");
    }

    // yt-dlp picks the extension — find the downloaded file
    const downloaded = fs
      .readdirSync(tmpDir)
      .find((f) => f.startsWith("download.") && !f.endsWith(".part"));
    if (!downloaded) {
      throw new Error("yt-dlp did not produce an output file");
    }
    const inputFile = path.join(tmpDir, downloaded);
    const outputFile = path.join(tmpDir, "output.mp3");

    if (segments && segments.length > 0) {
      await extractSegments(inputFile, segments, tmpDir, outputFile, progress);
    } else {
      await extractFull(inputFile, outputFile, progress);
    }

    // Clean up the downloaded source file
    fs.unlinkSync(inputFile);

    progress?.update("Probing duration...");
    const stats = fs.statSync(outputFile);
    const duration = await probeDuration(outputFile);

    return {
      filePath: outputFile,
      durationSeconds: duration,
      fileSizeBytes: stats.size,
    };
  } catch (error) {
    // Clean up tmp dir on failure
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

export async function extractFromFile(
  filePath: string,
  segments?: Segment[],
  progress?: ProgressReporter
): Promise<ExtractionResult> {
  const absPath = path.resolve(filePath);
  if (!fs.existsSync(absPath)) {
    throw new Error(`File not found: ${absPath}`);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sermon-"));

  try {
    // Copy source to temp dir so we don't modify the original
    progress?.update("Copying source file...");
    const ext = path.extname(absPath);
    const inputFile = path.join(tmpDir, `source${ext}`);
    fs.copyFileSync(absPath, inputFile);

    const outputFile = path.join(tmpDir, "output.mp3");

    if (segments && segments.length > 0) {
      await extractSegments(inputFile, segments, tmpDir, outputFile, progress);
    } else {
      await extractFull(inputFile, outputFile, progress);
    }

    // Clean up the copied source file
    fs.unlinkSync(inputFile);

    progress?.update("Probing duration...");
    const stats = fs.statSync(outputFile);
    const duration = await probeDuration(outputFile);

    return {
      filePath: outputFile,
      durationSeconds: duration,
      fileSizeBytes: stats.size,
    };
  } catch (error) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

async function extractSegments(
  inputFile: string,
  segments: Segment[],
  tmpDir: string,
  outputFile: string,
  progress?: ProgressReporter
): Promise<void> {
  const segmentFiles: string[] = [];

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segFile = path.join(tmpDir, `segment_${i}.mp3`);

    progress?.update(`Cutting segment ${i + 1}/${segments.length}...`);
    await runCommand("ffmpeg", {
      args: [
        "-i",
        inputFile,
        "-ss",
        seg.start,
        "-to",
        seg.end,
        "-b:a",
        "128k",
        "-map",
        "a",
        segFile,
      ],
    });

    segmentFiles.push(segFile);
  }

  // Write concat file list
  const concatList = path.join(tmpDir, "concat.txt");
  const lines = segmentFiles.map((f) => `file '${f}'`).join("\n");
  fs.writeFileSync(concatList, lines);

  // Concatenate segments
  progress?.update(`Concatenating ${segments.length} segments...`);
  await runCommand("ffmpeg", {
    args: ["-f", "concat", "-safe", "0", "-i", concatList, "-c", "copy", outputFile],
  });

  // Clean up segment files and concat list
  for (const f of segmentFiles) {
    fs.unlinkSync(f);
  }
  fs.unlinkSync(concatList);
}

async function extractFull(
  inputFile: string,
  outputFile: string,
  progress?: ProgressReporter
): Promise<void> {
  progress?.update("Transcoding full audio to MP3...");
  await runCommand("ffmpeg", {
    args: ["-i", inputFile, "-b:a", "128k", "-map", "a", outputFile],
  });
}

async function probeDuration(filePath: string): Promise<number> {
  const { stdout } = await runCommand("ffprobe", {
    args: [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "json",
      filePath,
    ],
  });

  const data = JSON.parse(stdout);
  const duration = parseFloat(data?.format?.duration);
  if (isNaN(duration)) {
    throw new Error("Could not determine audio duration from ffprobe output");
  }
  return Math.round(duration);
}
