import { describe, it, expect } from "vitest";
import { formatDuration } from "../services/rss";

describe("formatDuration", () => {
  it("formats zero seconds", () => {
    expect(formatDuration(0)).toBe("00:00:00");
  });

  it("formats seconds only", () => {
    expect(formatDuration(45)).toBe("00:00:45");
  });

  it("formats minutes and seconds", () => {
    expect(formatDuration(125)).toBe("00:02:05");
  });

  it("formats hours, minutes, seconds", () => {
    expect(formatDuration(3661)).toBe("01:01:01");
  });

  it("formats a typical sermon duration", () => {
    // 42 minutes 15 seconds
    expect(formatDuration(2535)).toBe("00:42:15");
  });

  it("formats large durations", () => {
    // 2 hours 30 minutes
    expect(formatDuration(9000)).toBe("02:30:00");
  });
});
