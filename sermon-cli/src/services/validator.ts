import fs from "fs";
import path from "path";
import { runCommand } from "../utils/run-command";

interface ValidationResult {
  valid: boolean;
  durationSeconds: number;
  formatName: string;
  bitRate: number;
}

export async function validateAudioFile(
  filePath: string,
  expectedDir?: string
): Promise<ValidationResult> {
  // Path traversal check: ensure file is within expected directory
  if (expectedDir) {
    const resolved = path.resolve(filePath);
    const resolvedDir = path.resolve(expectedDir);
    if (!resolved.startsWith(resolvedDir + path.sep)) {
      throw new Error("File path is outside the expected directory");
    }
  }

  if (!fs.existsSync(filePath)) {
    throw new Error(`Audio file does not exist: ${filePath}`);
  }

  const stats = fs.statSync(filePath);
  if (stats.size === 0) {
    throw new Error("Audio file is empty (0 bytes)");
  }

  const { stdout } = await runCommand("ffprobe", {
    args: [
      "-v",
      "error",
      "-show_entries",
      "format=duration,format_name,bit_rate",
      "-of",
      "json",
      filePath,
    ],
  });

  const data = JSON.parse(stdout);
  const format = data?.format;

  if (!format) {
    throw new Error("ffprobe returned no format data — file may be corrupt");
  }

  const formatName: string = format.format_name ?? "";
  if (!formatName.includes("mp3")) {
    throw new Error(
      `Expected MP3 format but got "${formatName}" — file may be corrupt`
    );
  }

  const durationSeconds = Math.round(parseFloat(format.duration));
  if (isNaN(durationSeconds) || durationSeconds <= 0) {
    throw new Error("Audio file has invalid duration");
  }

  const bitRate = parseInt(format.bit_rate, 10) || 0;

  return { valid: true, durationSeconds, formatName, bitRate };
}
