import { describe, it, expect } from "vitest";
import {
  youtubeUrlSchema,
  segmentsSchema,
  publishInputSchema,
} from "../utils/validation";

describe("youtubeUrlSchema", () => {
  it("accepts valid youtube.com URLs", () => {
    expect(
      youtubeUrlSchema.safeParse("https://www.youtube.com/watch?v=abc123")
        .success
    ).toBe(true);
  });

  it("accepts youtu.be short URLs", () => {
    expect(
      youtubeUrlSchema.safeParse("https://youtu.be/abc123").success
    ).toBe(true);
  });

  it("accepts youtube.com without www", () => {
    expect(
      youtubeUrlSchema.safeParse("https://youtube.com/watch?v=abc123").success
    ).toBe(true);
  });

  it("rejects non-YouTube URLs", () => {
    const result = youtubeUrlSchema.safeParse("https://vimeo.com/12345");
    expect(result.success).toBe(false);
  });

  it("rejects invalid URLs", () => {
    expect(youtubeUrlSchema.safeParse("not-a-url").success).toBe(false);
  });

  it("rejects empty string", () => {
    expect(youtubeUrlSchema.safeParse("").success).toBe(false);
  });
});

describe("segmentsSchema", () => {
  it("accepts valid segments", () => {
    const result = segmentsSchema.safeParse([
      { start: "00:11:35", end: "00:13:23" },
      { start: "00:43:15", end: "01:13:22" },
    ]);
    expect(result.success).toBe(true);
  });

  it("rejects empty array", () => {
    expect(segmentsSchema.safeParse([]).success).toBe(false);
  });

  it("rejects segment where start >= end", () => {
    const result = segmentsSchema.safeParse([
      { start: "01:00:00", end: "00:30:00" },
    ]);
    expect(result.success).toBe(false);
  });

  it("rejects invalid time format", () => {
    const result = segmentsSchema.safeParse([
      { start: "1:2:3", end: "4:5:6" },
    ]);
    expect(result.success).toBe(false);
  });

  it("rejects segment where start equals end", () => {
    const result = segmentsSchema.safeParse([
      { start: "00:10:00", end: "00:10:00" },
    ]);
    expect(result.success).toBe(false);
  });
});

describe("publishInputSchema", () => {
  const valid = {
    url: "https://www.youtube.com/watch?v=abc123",
    title: "Test Sermon",
    speaker: "Jane Smith",
    series: "Test Series",
    passage: "John 3:16",
    date: "2026-03-16",
  };

  it("accepts valid input", () => {
    expect(publishInputSchema.safeParse(valid).success).toBe(true);
  });

  it("accepts input with optional fields", () => {
    const result = publishInputSchema.safeParse({
      ...valid,
      summary: "A brief summary",
      segments: [{ start: "00:00:00", end: "00:05:00" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects title over 200 chars", () => {
    const result = publishInputSchema.safeParse({
      ...valid,
      title: "x".repeat(201),
    });
    expect(result.success).toBe(false);
  });

  it("rejects empty title", () => {
    const result = publishInputSchema.safeParse({ ...valid, title: "" });
    expect(result.success).toBe(false);
  });

  it("rejects invalid date format", () => {
    const result = publishInputSchema.safeParse({
      ...valid,
      date: "March 16",
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-YouTube URL", () => {
    const result = publishInputSchema.safeParse({
      ...valid,
      url: "https://example.com/video",
    });
    expect(result.success).toBe(false);
  });
});
