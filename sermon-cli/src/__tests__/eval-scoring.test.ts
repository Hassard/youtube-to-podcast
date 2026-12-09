import { describe, it, expect } from "vitest";
import {
  scoreSegments,
  deservedConfidence,
  summarize,
  normalizePassage,
} from "../services/eval-scoring";

const actual = [
  { start: "00:20:58", end: "00:22:56" },
  { start: "00:48:58", end: "01:13:34" },
];

describe("scoreSegments", () => {
  it("pairs by position when counts match and signs errors", () => {
    const s = scoreSegments(actual, [
      { start: "00:20:55", end: "00:22:56" },
      { start: "00:49:30", end: "01:13:00" },
    ]);
    expect(s.countMatches).toBe(true);
    expect(s.cuts.map((c) => c.errorSeconds)).toEqual([-3, 0, 32, -34]);
    expect(s.maxAbsError).toBe(34);
    expect(deservedConfidence(s)).toBe("medium");
  });

  it("pairs by overlap when the counts differ", () => {
    const s = scoreSegments(actual, [{ start: "00:49:00", end: "01:13:34" }]);
    expect(s.countMatches).toBe(false);
    // Neither actual segment overlaps-out the other; the reading pairs with the
    // only suggestion, which is far away.
    expect(s.cuts[2].errorSeconds).toBe(2);
    expect(s.cuts[0].errorSeconds).toBe(49 * 60 - (20 * 60 + 58));
    expect(deservedConfidence(s)).toBe("low");
  });

  it("deserves high confidence when every cut is within 15s", () => {
    expect(deservedConfidence(scoreSegments(actual, actual))).toBe("high");
  });
});

describe("summarize", () => {
  it("counts cuts within thresholds and calibrates confidence", () => {
    const perfect = scoreSegments(actual, actual);
    const off = scoreSegments(actual, [
      { start: "00:20:58", end: "00:22:56" },
      { start: "00:48:58", end: "01:15:34" }, // +120s
    ]);
    const s = summarize([
      { id: 1, title: "A", score: perfect, confidence: "high" },
      { id: 2, title: "B", score: off, confidence: "high" },
    ]);
    expect(s.totalCuts).toBe(8);
    expect(s.withinNear).toBe(7);
    expect(s.withinFar).toBe(7);
    expect(s.worst[0]).toMatchObject({ id: 2, kind: "end", errorSeconds: 120 });
    expect(s.confidence.high).toEqual({ count: 2, deserved: 1, medianMaxError: 60 });
    expect(s.confidenceMatchRate).toBe(0.5);
  });
});

describe("normalizePassage", () => {
  it("ignores spacing and dash style", () => {
    expect(normalizePassage("Ephesians 1:15–23")).toBe(normalizePassage("Ephesians 1: 15-23"));
  });
});
