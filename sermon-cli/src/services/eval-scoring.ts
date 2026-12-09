import { parseTime } from "../utils/validation";
import type { Segment } from "../utils/validation";

export type Confidence = "high" | "medium" | "low";

export interface CutScore {
  segment: number; // 1-based index into the actual segments
  kind: "start" | "end";
  actual: string;
  suggested: string;
  /** suggested − actual, in seconds (negative = cut too early). */
  errorSeconds: number;
}

export interface SegmentScore {
  countMatches: boolean;
  actualCount: number;
  suggestedCount: number;
  cuts: CutScore[];
  maxAbsError: number;
}

export const NEAR_SECONDS = 15;
export const FAR_SECONDS = 60;

function overlap(a: Segment, b: Segment): number {
  const lo = Math.max(parseTime(a.start), parseTime(b.start));
  const hi = Math.min(parseTime(a.end), parseTime(b.end));
  return Math.max(0, hi - lo);
}

function midpoint(s: Segment): number {
  return (parseTime(s.start) + parseTime(s.end)) / 2;
}

/**
 * Compares suggested segments with the ones actually used. When the counts
 * match, segments pair up by position; otherwise each actual segment pairs
 * with the suggested segment it overlaps most (nearest midpoint if none).
 */
export function scoreSegments(actual: Segment[], suggested: Segment[]): SegmentScore {
  const countMatches = actual.length === suggested.length;
  const cuts: CutScore[] = [];

  actual.forEach((a, i) => {
    let match: Segment;
    if (countMatches) {
      match = suggested[i];
    } else {
      match = suggested.reduce((best, s) => {
        const o = overlap(a, s) - overlap(a, best);
        if (o !== 0) return o > 0 ? s : best;
        return Math.abs(midpoint(s) - midpoint(a)) < Math.abs(midpoint(best) - midpoint(a))
          ? s
          : best;
      });
    }
    cuts.push({
      segment: i + 1,
      kind: "start",
      actual: a.start,
      suggested: match.start,
      errorSeconds: parseTime(match.start) - parseTime(a.start),
    });
    cuts.push({
      segment: i + 1,
      kind: "end",
      actual: a.end,
      suggested: match.end,
      errorSeconds: parseTime(match.end) - parseTime(a.end),
    });
  });

  return {
    countMatches,
    actualCount: actual.length,
    suggestedCount: suggested.length,
    cuts,
    maxAbsError: Math.max(0, ...cuts.map((c) => Math.abs(c.errorSeconds))),
  };
}

/** The confidence a reply *should* have given, judged by its worst cut. */
export function deservedConfidence(score: SegmentScore): Confidence {
  if (!score.countMatches) return "low";
  if (score.maxAbsError <= NEAR_SECONDS) return "high";
  if (score.maxAbsError <= FAR_SECONDS) return "medium";
  return "low";
}

export interface EvalRow {
  id: number;
  title: string;
  score: SegmentScore;
  confidence: Confidence;
}

export interface EvalSummary {
  sermons: number;
  totalCuts: number;
  withinNear: number;
  withinFar: number;
  countMatches: number;
  worst: Array<CutScore & { id: number; title: string }>;
  confidence: Record<Confidence, { count: number; deserved: number; medianMaxError: number | null }>;
  confidenceMatchRate: number;
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarize(rows: EvalRow[], worstCount = 5): EvalSummary {
  const allCuts = rows.flatMap((r) => r.score.cuts.map((c) => ({ ...c, id: r.id, title: r.title })));
  const levels: Confidence[] = ["high", "medium", "low"];

  const confidence = Object.fromEntries(
    levels.map((level) => {
      const at = rows.filter((r) => r.confidence === level);
      return [
        level,
        {
          count: at.length,
          deserved: at.filter((r) => deservedConfidence(r.score) === level).length,
          medianMaxError: median(at.map((r) => r.score.maxAbsError)),
        },
      ];
    })
  ) as EvalSummary["confidence"];

  const matched = rows.filter((r) => deservedConfidence(r.score) === r.confidence).length;

  return {
    sermons: rows.length,
    totalCuts: allCuts.length,
    withinNear: allCuts.filter((c) => Math.abs(c.errorSeconds) <= NEAR_SECONDS).length,
    withinFar: allCuts.filter((c) => Math.abs(c.errorSeconds) <= FAR_SECONDS).length,
    countMatches: rows.filter((r) => r.score.countMatches).length,
    worst: [...allCuts]
      .sort((a, b) => Math.abs(b.errorSeconds) - Math.abs(a.errorSeconds))
      .slice(0, worstCount),
    confidence,
    confidenceMatchRate: rows.length ? matched / rows.length : 0,
  };
}

/** Loose comparison for passages: "Ephesians 1:15–23" ≈ "Ephesians 1: 15-23". */
export function normalizePassage(p: string): string {
  return p.toLowerCase().replace(/[–—]/g, "-").replace(/\s+/g, "");
}
