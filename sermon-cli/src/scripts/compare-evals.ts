/**
 * Side-by-side comparison of `auto eval` results files.
 * Usage: npx ts-node src/scripts/compare-evals.ts <results1.json> <results2.json> ...
 */
import fs from "fs";
import path from "path";
import { NEAR_SECONDS, FAR_SECONDS, normalizePassage } from "../services/eval-scoring";

interface Cut { segment: number; kind: string; errorSeconds: number }
interface Row {
  id: number;
  actual: { speaker: string; series: string; passage: string };
  analysis?: { speaker: string; series: string; passage: string; confidence: string };
  attempts?: number;
  score?: { countMatches: boolean; cuts: Cut[] };
  error?: string;
  seconds: number;
  llmCalls?: { promptTokens: number; outputTokens: number }[];
}
interface Run {
  config?: { backend: string; model: string; think: unknown; label: string | null };
  results: Row[];
}

const median = (xs: number[]) => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: compare-evals <results.json> ...");
  process.exit(1);
}

const columns = files.map((f) => {
  const run: Run = JSON.parse(fs.readFileSync(f, "utf8"));
  const rows = run.results;
  const ok = rows.filter((r) => r.analysis && r.score);
  const cuts = ok.flatMap((r) => r.score!.cuts);
  const calls = rows.flatMap((r) => r.llmCalls ?? []);
  const name =
    run.config?.label ??
    (run.config ? `${run.config.backend}:${run.config.model}${run.config.think === "default" || run.config.think == null ? "" : `/think-${run.config.think}`}` : path.basename(f));
  return {
    name,
    metrics: {
      "sermons": `${ok.length}/${rows.length}`,
      "failed": String(rows.length - ok.length),
      "retried (2 attempts)": String(ok.filter((r) => r.attempts === 2).length),
      "segment count right": pct(ok.filter((r) => r.score!.countMatches).length, ok.length),
      [`cuts within ±${NEAR_SECONDS}s`]: pct(cuts.filter((c) => Math.abs(c.errorSeconds) <= NEAR_SECONDS).length, cuts.length),
      [`cuts within ±${FAR_SECONDS}s`]: pct(cuts.filter((c) => Math.abs(c.errorSeconds) <= FAR_SECONDS).length, cuts.length),
      "speaker right": pct(ok.filter((r) => r.analysis!.speaker === r.actual.speaker).length, ok.length),
      "series right": pct(ok.filter((r) => r.analysis!.series === r.actual.series).length, ok.length),
      "passage right": pct(ok.filter((r) => normalizePassage(r.analysis!.passage) === normalizePassage(r.actual.passage)).length, ok.length),
      "median s/sermon": Math.round(median(rows.map((r) => r.seconds))).toString(),
      "median prompt tokens": calls.length ? String(median(calls.map((c) => c.promptTokens))) : "—",
      "median output tokens": calls.length ? String(median(calls.map((c) => c.outputTokens))) : "—",
    } as Record<string, string>,
    byId: new Map(rows.map((r) => [r.id, r])),
  };
});

const labels = Object.keys(columns[0].metrics);
const w0 = Math.max(...labels.map((l) => l.length)) + 2;
const w = Math.max(18, ...columns.map((c) => c.name.length + 2));
console.log("".padEnd(w0) + columns.map((c) => c.name.padEnd(w)).join(""));
for (const l of labels) {
  console.log(l.padEnd(w0) + columns.map((c) => (c.metrics[l] ?? "").padEnd(w)).join(""));
}

// Per-sermon worst cut error, so disagreements stand out.
console.log("\nWorst cut error per sermon (s):");
const ids = [...new Set(columns.flatMap((c) => [...c.byId.keys()]))].sort((a, b) => b - a);
for (const id of ids) {
  const cells = columns.map((c) => {
    const r = c.byId.get(id);
    if (!r) return "n/a";
    if (!r.score) return "FAIL";
    const worst = Math.max(0, ...r.score.cuts.map((x) => Math.abs(x.errorSeconds)));
    return `${worst}${r.score.countMatches ? "" : " (count ✗)"}`;
  });
  console.log(`#${String(id).padEnd(5)}` + cells.map((x) => x.padEnd(w)).join(""));
}
