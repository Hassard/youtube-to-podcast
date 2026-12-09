import { describe, it, expect, vi } from "vitest";
import {
  parseAnalysis,
  extractJson,
  analyzeSermon,
  buildPrompt,
  systemPrompt,
  excerptAround,
  mergeCloseSegments,
  parseClaudeEnvelope,
} from "../services/sermon-analyzer";
import type { AnalyzerContext } from "../services/sermon-analyzer";

const opts = {
  durationSeconds: 4723, // 01:18:43
  speakers: ["John Smith", "Sarah Brown"],
  series: ["Deep & Wide: Deep Faith, Wide Impact", "Guest Speaker"],
};

const good = {
  segments: [
    { start: "00:20:58", end: "00:22:56" },
    { start: "00:48:58", end: "01:13:34" },
  ],
  passage: "Ephesians 3:8-13",
  title: "We have access",
  summary: "John Smith continues our series in Ephesians.",
  speaker: "John Smith",
  series: "Deep & Wide: Deep Faith, Wide Impact",
  confidence: "high",
  notes: "",
};

const reply = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...good, ...overrides });

describe("parseAnalysis", () => {
  it("accepts a good reply", () => {
    const r = parseAnalysis(reply(), opts);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.value.segments).toHaveLength(2);
  });

  it("accepts JSON wrapped in fences or prose", () => {
    expect(parseAnalysis("```json\n" + reply() + "\n```", opts).ok).toBe(true);
    expect(parseAnalysis("Here you go:\n" + reply(), opts).ok).toBe(true);
  });

  it("defaults notes to an empty string", () => {
    const { notes: _notes, ...rest } = good;
    const r = parseAnalysis(JSON.stringify(rest), opts);
    expect(r.ok && r.value.notes).toBe("");
  });

  it("accepts new:<name> speakers and series", () => {
    expect(parseAnalysis(reply({ speaker: "new:Jane Smith", series: "new:Advent 2026" }), opts).ok).toBe(true);
  });

  it.each([
    ["no JSON at all", "I couldn't find the sermon, sorry."],
    ["truncated JSON", reply().slice(0, 80)],
    ["missing title", JSON.stringify({ ...good, title: undefined })],
    ["bad confidence", reply({ confidence: "very high" })],
    ["badly formatted time", reply({ segments: [{ start: "0:20:58", end: "00:22:56" }] })],
    ["empty segments", reply({ segments: [] })],
    ["start after end", reply({ segments: [{ start: "00:30:00", end: "00:20:00" }] })],
    ["unknown speaker", reply({ speaker: "Rev John Smith" })],
    ["unknown series", reply({ series: "Ephesians" })],
    ["empty new: name", reply({ speaker: "new:" })],
  ])("rejects %s", (_label, text) => {
    expect(parseAnalysis(text, opts).ok).toBe(false);
  });

  it("rejects a segment that runs past the end of the video", () => {
    const r = parseAnalysis(
      reply({ segments: [{ start: "01:10:00", end: "01:20:00" }] }),
      opts
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/after the end of the video \(01:18:43\)/);
  });

  it("rejects overlapping or out-of-order segments", () => {
    const r = parseAnalysis(
      reply({
        segments: [
          { start: "00:48:58", end: "01:13:34" },
          { start: "00:20:58", end: "00:22:56" },
        ],
      }),
      opts
    );
    expect(r.ok).toBe(false);
  });
});

describe("extractJson", () => {
  it("throws when there is no object", () => {
    expect(() => extractJson("nothing here")).toThrow();
  });
});

describe("analyzeSermon", () => {
  const ctx: AnalyzerContext = {
    church: "Example Presbyterian Church",
    video: { title: "Sunday Morning Worship", description: "led by Rev John Smith", durationSeconds: 4723 },
    transcript: [{ seconds: 1258, text: "Bibles at the ready." }],
    speakers: opts.speakers,
    series: opts.series,
    styleExamples: [],
    workedExamples: [],
  };

  it("returns the first valid reply", async () => {
    const claude = vi.fn().mockResolvedValue(reply());
    const r = await analyzeSermon(ctx, { claude });
    expect(r.attempts).toBe(1);
    expect(claude).toHaveBeenCalledTimes(1);
  });

  it("names the church in the system prompt on every attempt", async () => {
    const claude = vi.fn().mockResolvedValueOnce("not json").mockResolvedValueOnce(reply());
    await analyzeSermon(ctx, { claude });
    expect(claude.mock.calls[0][1]).toBe(systemPrompt("Example Presbyterian Church"));
    expect(claude.mock.calls[1][1]).toContain("Sunday services at Example Presbyterian Church.");
  });

  it("retries once with the validation error, then succeeds", async () => {
    const claude = vi
      .fn()
      .mockResolvedValueOnce(reply({ speaker: "Rev John Smith" }))
      .mockResolvedValueOnce(reply());
    const r = await analyzeSermon(ctx, { claude });
    expect(r.attempts).toBe(2);
    expect(claude.mock.calls[1][0]).toContain('speaker "Rev John Smith" is not an existing speaker');
  });

  it("fails after two invalid replies", async () => {
    const claude = vi.fn().mockResolvedValue("not json");
    await expect(analyzeSermon(ctx, { claude })).rejects.toThrow(/invalid after a retry/);
    expect(claude).toHaveBeenCalledTimes(2);
  });
});

describe("buildPrompt / excerptAround", () => {
  const transcript = [
    { seconds: 1250, text: "in Jesus' name. Amen." },
    { seconds: 1259, text: "Bibles at the ready." },
    { seconds: 1261, text: "Ephesians 3:8. Go." },
    { seconds: 1400, text: "far away" },
  ];

  it("inserts the cut marker before the first line at or after the cut", () => {
    const ex = excerptAround(transcript, 1258, "segment 1 of 2 STARTS here");
    expect(ex.split("\n")).toEqual([
      "[00:20:50] in Jesus' name. Amen.",
      ">>> CUT 00:20:58 — segment 1 of 2 STARTS here",
      "[00:20:59] Bibles at the ready.",
      "[00:21:01] Ephesians 3:8. Go.",
    ]);
  });

  it("includes the transcript, names and description", () => {
    const p = buildPrompt({
      church: "Example Presbyterian Church",
      video: { title: "T", description: "led by Rev John Smith", durationSeconds: 4723 },
      transcript,
      speakers: ["John Smith"],
      series: ["Guest Speaker"],
      styleExamples: [],
      workedExamples: [],
    });
    expect(p).toContain("[00:20:59] Bibles at the ready.");
    expect(p).toContain("- John Smith");
    expect(p).toContain("led by Rev John Smith");
    expect(p).toContain("Video length: 01:18:43");
  });
});

describe("mergeCloseSegments", () => {
  it("joins segments less than 60s apart and keeps larger gaps", () => {
    expect(
      mergeCloseSegments([
        { start: "00:24:38", end: "00:27:28" },
        { start: "00:27:53", end: "00:38:59" }, // 25s aside → merged
        { start: "00:41:17", end: "00:53:55" }, // 138s hymn → kept separate
      ])
    ).toEqual([
      { start: "00:24:38", end: "00:38:59" },
      { start: "00:41:17", end: "00:53:55" },
    ]);
  });

  it("joins touching segments", () => {
    expect(
      mergeCloseSegments([
        { start: "00:36:44", end: "00:40:03" },
        { start: "00:40:03", end: "01:00:42" },
      ])
    ).toEqual([{ start: "00:36:44", end: "01:00:42" }]);
  });

  it("does not mutate its input", () => {
    const input = [
      { start: "00:00:10", end: "00:00:20" },
      { start: "00:00:30", end: "00:00:40" },
    ];
    mergeCloseSegments(input);
    expect(input[0].end).toBe("00:00:20");
  });

  it("is applied to analyzeSermon's result", async () => {
    const claude = vi.fn().mockResolvedValue(
      reply({
        segments: [
          { start: "00:20:58", end: "00:22:56" },
          { start: "00:23:10", end: "01:13:34" },
        ],
      })
    );
    const r = await analyzeSermon(
      {
        church: "Example Presbyterian Church",
        video: { title: "T", description: "", durationSeconds: 4723 },
        transcript: [],
        speakers: opts.speakers,
        series: opts.series,
        styleExamples: [],
        workedExamples: [],
      },
      { claude }
    );
    expect(r.analysis.segments).toEqual([{ start: "00:20:58", end: "01:13:34" }]);
  });
});

describe("parseClaudeEnvelope", () => {
  it("returns the result text", () => {
    expect(parseClaudeEnvelope(JSON.stringify({ is_error: false, result: "{}" }))).toBe("{}");
  });

  it("surfaces claude's own error message", () => {
    const out = JSON.stringify({ is_error: true, terminal_reason: "api_error", result: "Not logged in · Please run /login" });
    expect(() => parseClaudeEnvelope(out)).toThrow("claude failed (api_error): Not logged in · Please run /login");
  });

  it("rejects non-JSON output", () => {
    expect(() => parseClaudeEnvelope("segfault")).toThrow(/non-JSON/);
  });
});
