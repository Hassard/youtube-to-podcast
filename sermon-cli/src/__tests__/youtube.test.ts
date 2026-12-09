import { describe, it, expect, vi } from "vitest";
import {
  condenseVtt,
  formatTranscript,
  releaseTimestampToLondon,
  extractVideoId,
  parseVideoInfo,
  parseVideoInfoPrint,
  londonDate,
  withRateLimitRetry,
  mostRecentSundayLondon,
} from "../services/youtube";

// Trimmed from a real auto-caption file: rolling two-line cues,
// each followed by a 10ms "hold" cue, plus music-only cues separated by blanks.
const SAMPLE_VTT = `WEBVTT
Kind: captions
Language: en

00:00:27.199 --> 00:01:18.870 align:start position:0%

Heat. Heat.

00:01:18.870 --> 00:01:18.880 align:start position:0%



00:01:18.880 --> 00:01:57.910 align:start position:0%

Heat. Heat.

00:06:15.759 --> 00:06:20.710 align:start position:0%

Good<00:06:16.080><c> morning</c><00:06:16.400><c> everyone.</c>

00:06:20.710 --> 00:06:20.720 align:start position:0%
Good morning everyone.


00:06:20.720 --> 00:06:22.469 align:start position:0%
Good morning everyone.
Don't<00:06:20.960><c> think</c><00:06:21.039><c> that</c><00:06:21.280><c> was</c><00:06:21.440><c> me.</c>

00:06:22.469 --> 00:06:22.479 align:start position:0%
Don't think that was me.


00:06:22.479 --> 00:06:24.950 align:start position:0%
Don't think that was me.
&gt;&gt; Rock<00:06:22.800><c> &amp;</c><00:06:23.039><c> roll</c>

01:02:03.000 --> 01:02:05.000 align:start position:0%
&gt;&gt; Rock &amp; roll
Amen.
`;

describe("condenseVtt", () => {
  const lines = condenseVtt(SAMPLE_VTT);

  it("keeps each spoken line once, dropping rolling and hold-cue repeats", () => {
    expect(lines.map((l) => l.text)).toEqual([
      "Heat. Heat.",
      "Good morning everyone.",
      "Don't think that was me.",
      ">> Rock & roll",
      "Amen.",
    ]);
  });

  it("timestamps each line with the start of the cue it first appears in", () => {
    expect(lines.map((l) => l.seconds)).toEqual([27, 375, 380, 382, 3723]);
  });

  it("strips inline word-timing tags and decodes entities", () => {
    expect(lines.some((l) => /<|&gt;|&amp;/.test(l.text))).toBe(false);
  });

  it("formats as [HH:MM:SS] text lines", () => {
    expect(formatTranscript(lines).split("\n")[1]).toBe("[00:06:15] Good morning everyone.");
    expect(formatTranscript(lines).split("\n")[4]).toBe("[01:02:03] Amen.");
  });

  it("handles CRLF line endings and empty input", () => {
    expect(condenseVtt(SAMPLE_VTT.replace(/\n/g, "\r\n"))).toEqual(lines);
    expect(condenseVtt("WEBVTT\n\n")).toEqual([]);
  });
});

describe("releaseTimestampToLondon", () => {
  it("rounds 10:54 UTC in November (GMT) to 11:00", () => {
    // 2026-11-15T10:54:11Z — the real 15 Nov stream
    expect(releaseTimestampToLondon(1794740051)).toBe("2026-11-15 11:00:00");
  });

  it("applies BST in summer (09:52 UTC → 11:00 BST)", () => {
    const ts = Date.UTC(2026, 6, 19, 9, 52, 0) / 1000;
    expect(releaseTimestampToLondon(ts)).toBe("2026-07-19 11:00:00");
  });

  it("rounds to the nearer half hour", () => {
    expect(releaseTimestampToLondon(Date.UTC(2026, 10, 15, 18, 14) / 1000)).toBe("2026-11-15 18:00:00");
    expect(releaseTimestampToLondon(Date.UTC(2026, 10, 15, 18, 16) / 1000)).toBe("2026-11-15 18:30:00");
    expect(releaseTimestampToLondon(Date.UTC(2026, 10, 15, 18, 45) / 1000)).toBe("2026-11-15 19:00:00");
  });

  it("rolls over the date at midnight", () => {
    expect(releaseTimestampToLondon(Date.UTC(2026, 10, 15, 23, 50) / 1000)).toBe("2026-11-16 00:00:00");
  });

  it("londonDate uses London's calendar day, not UTC's", () => {
    // 23:30 UTC on 4 Jul is 00:30 BST on 5 Jul
    expect(londonDate(new Date(Date.UTC(2026, 6, 4, 23, 30)))).toBe("2026-07-05");
  });
});

describe("extractVideoId", () => {
  it.each([
    ["https://www.youtube.com/watch?v=2xi_krelkv4", "2xi_krelkv4"],
    ["https://www.youtube.com/watch?v=Q_hAP7tQ0Q4&t=3s", "Q_hAP7tQ0Q4"],
    ["https://youtube.com/watch?v=nBF4H8nSnMw&t=4663s", "nBF4H8nSnMw"],
    ["https://youtu.be/abc-123", "abc-123"],
    ["https://www.youtube.com/live/mIZG6Oj1lA0?si=x", "mIZG6Oj1lA0"],
  ])("%s → %s", (url, id) => {
    expect(extractVideoId(url)).toBe(id);
  });

  it("returns null for non-video URLs", () => {
    expect(extractVideoId("not a url")).toBeNull();
    expect(extractVideoId("https://www.youtube.com/channel/UCx")).toBeNull();
  });
});

describe("parseVideoInfo", () => {
  const base = {
    id: "abc",
    title: "Sunday Morning Worship",
    description: "led by Rev John Smith",
    release_timestamp: 1794740051,
    duration: 4723.4,
  };

  it("treats a VOD with https audio and English captions as processed", () => {
    const info = parseVideoInfo({
      ...base,
      live_status: "was_live",
      formats: [{ protocol: "https", acodec: "opus" }, { protocol: "m3u8_native", acodec: "none" }],
      automatic_captions: { "en-orig": [], fr: [] },
    });
    expect(info).toMatchObject({
      url: "https://www.youtube.com/watch?v=abc",
      durationSeconds: 4723,
      processed: true,
      hasCaptions: true,
    });
  });

  it("is not processed while only DASH fragments are available", () => {
    const info = parseVideoInfo({
      ...base,
      live_status: "post_live",
      formats: [{ protocol: "http_dash_segments", acodec: "opus" }],
      automatic_captions: {},
    });
    expect(info.processed).toBe(false);
    expect(info.hasCaptions).toBe(false);
  });

  it("is not processed while live", () => {
    const info = parseVideoInfo({
      ...base,
      live_status: "is_live",
      formats: [{ protocol: "https", acodec: "opus" }],
    });
    expect(info.processed).toBe(false);
  });
});

describe("parseVideoInfoPrint", () => {
  it("merges the metadata line and the trimmed formats line", () => {
    const stdout =
      '{"id": "abc", "title": "Sunday", "live_status": "was_live", "automatic_captions": {"en": []}}\n' +
      '[{"protocol": "https", "acodec": "opus"}]\n';
    const info = parseVideoInfo(parseVideoInfoPrint(stdout));
    expect(info).toMatchObject({ id: "abc", processed: true, hasCaptions: true });
  });

  it("treats yt-dlp's NA for missing formats as no formats", () => {
    expect(parseVideoInfoPrint('{"id": "abc"}\nNA\n').formats).toEqual([]);
    expect(parseVideoInfoPrint('{"id": "abc"}').formats).toEqual([]);
  });
});

describe("withRateLimitRetry", () => {
  const sleep = vi.fn().mockResolvedValue(undefined);

  it("retries on HTTP 429 and then succeeds", async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error("ERROR: Unable to download video subtitles for 'en': HTTP Error 429: Too Many Requests"))
      .mockResolvedValueOnce("ok");
    await expect(withRateLimitRetry(fn, [10, 20], sleep)).resolves.toBe("ok");
    expect(sleep).toHaveBeenCalledWith(10);
  });

  it("gives up after the last delay", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("HTTP Error 429"));
    await expect(withRateLimitRetry(fn, [1, 1], sleep)).rejects.toThrow("429");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("does not retry other errors", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("Video unavailable"));
    await expect(withRateLimitRetry(fn, [1], sleep)).rejects.toThrow("unavailable");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe("mostRecentSundayLondon", () => {
  it("is today on a Sunday", () => {
    expect(mostRecentSundayLondon(new Date("2026-11-15T14:00:00Z"))).toBe("2026-11-15");
  });

  it("is yesterday on a Monday morning", () => {
    expect(mostRecentSundayLondon(new Date("2026-11-16T09:00:00Z"))).toBe("2026-11-15");
  });

  it("uses London's date around midnight in summer (BST)", () => {
    // 23:30 UTC Sunday 19 Jul is 00:30 BST Monday 20 Jul — still last Sunday
    expect(mostRecentSundayLondon(new Date("2026-07-19T23:30:00Z"))).toBe("2026-07-19");
    // 23:30 UTC Saturday 18 Jul is 00:30 BST Sunday 19 Jul
    expect(mostRecentSundayLondon(new Date("2026-07-18T23:30:00Z"))).toBe("2026-07-19");
  });

  it("goes back across a month boundary", () => {
    expect(mostRecentSundayLondon(new Date("2026-12-02T12:00:00Z"))).toBe("2026-11-29");
  });
});
