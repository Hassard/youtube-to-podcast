import { describe, it, expect, vi, afterEach } from "vitest";
import {
  notify,
  buildPayload,
  draftReadyNotification,
  notReadyNotification,
  failureNotification,
} from "../services/notify";
import type { Analysis } from "../services/sermon-analyzer";

const analysis: Analysis = {
  segments: [
    { start: "00:20:58", end: "00:22:56" },
    { start: "00:48:58", end: "01:13:34" },
  ],
  passage: "Ephesians 3:8-13",
  title: "We have access",
  summary: "…",
  speaker: "John Smith",
  series: "Deep & Wide",
  confidence: "high",
  notes: "Check the reading end.",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("notification content", () => {
  it("describes a draft with segments, length, notes and the approve command", () => {
    const n = draftReadyNotification({
      sermonId: 43,
      analysis,
      speaker: "John Smith",
      series: "Deep & Wide",
      createdSpeaker: false,
      createdSeries: true,
      durationSeconds: 1594,
      audioUrl: "https://cdn/audio.mp3",
    });
    expect(n.title).toBe("Sermon draft ready: We have access");
    expect(n.message).toContain("Segments: 00:20:58–00:22:56, 00:48:58–01:13:34");
    expect(n.message).toContain("Length: 00:26:34 · Confidence: high");
    expect(n.message).toContain("NEW series created: Deep & Wide");
    expect(n.message).not.toContain("NEW speaker");
    expect(n.message).toContain("Notes: Check the reading end.");
    expect(n.message).toContain("sermon-cli approve 43");
    expect(n.url).toBe("https://cdn/audio.mp3");
  });

  it("says why a stream wasn't drafted", () => {
    expect(notReadyNotification({ reason: "no-captions", videoUrl: "u", videoTitle: "t" }).title).toMatch(/no captions/);
    expect(notReadyNotification({ reason: "not-processed", videoUrl: "u", videoTitle: "t" }).title).toMatch(/not processed/);
  });

  it("truncates long failure messages", () => {
    const n = failureNotification({ step: "analyse with LLM", error: "x".repeat(2000) });
    expect(n.title).toBe("Sermon automation failed (analyse with LLM)");
    expect(n.message.length).toBeLessThanOrEqual(600);
  });

  it("adds iOS and Android tap actions only when there is a URL", () => {
    expect(buildPayload({ title: "a", message: "b", url: "https://x" })).toEqual({
      title: "a",
      message: "b",
      data: { url: "https://x", clickAction: "https://x" },
    });
    expect(buildPayload({ title: "a", message: "b" })).toEqual({ title: "a", message: "b" });
  });
});

describe("notify", () => {
  it("logs to the console when Home Assistant isn't configured", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await notify({ title: "Hello", message: "World" }, {});
    expect(fetch).not.toHaveBeenCalled();
    expect(log.mock.calls[0][0]).toContain("Hello");
  });

  it("posts to the HA notify service with a bearer token", async () => {
    const fetch = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(console, "log").mockImplementation(() => {});
    await notify(
      { title: "T", message: "M", url: "https://x" },
      { HA_URL: "http://ha:8123/", HA_TOKEN: "tok", HA_NOTIFY_SERVICE: "mobile_app_phone" }
    );
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe("http://ha:8123/api/services/notify/mobile_app_phone");
    expect(init.headers.Authorization).toBe("Bearer tok");
    expect(JSON.parse(init.body).data.clickAction).toBe("https://x");
  });

  it("never throws when Home Assistant is down", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      notify({ title: "T", message: "M" }, { HA_URL: "http://ha", HA_TOKEN: "t", HA_NOTIFY_SERVICE: "s" })
    ).resolves.toBeUndefined();
    expect(err.mock.calls[0][0]).toContain("ECONNREFUSED");
  });
});
