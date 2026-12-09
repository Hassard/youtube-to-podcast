import fs from "fs";
import path from "path";
import { z } from "zod";
import { segmentsSchema } from "../utils/validation";
import type { Segment } from "../utils/validation";

/**
 * Expected segments that override the stored ones when scoring `auto eval`.
 * Use them where a published cut doesn't follow the cutting rules (which are
 * the intended behaviour), so the eval doesn't tune the prompt towards
 * one-offs. The published episodes themselves are left untouched.
 *
 * Kept out of Git: they describe your own sermons. Copy
 * eval-corrections.example.json to eval-corrections.json, or point
 * SERMON_EVAL_CORRECTIONS at another file.
 */
export type EvalCorrections = Record<number, { segments: Segment[]; reason: string }>;

export const DEFAULT_EVAL_CORRECTIONS_FILE = path.resolve(__dirname, "../../eval-corrections.json");

// Keys are checked in superRefine rather than in the key schema: zod 4 reports a
// bad record key only as "Invalid key in record" and drops the custom message.
const correctionsSchema = z
  .record(z.string(), z.object({ segments: segmentsSchema, reason: z.string().min(1) }))
  .superRefine((entries, ctx) => {
    for (const key of Object.keys(entries)) {
      if (!/^\d+$/.test(key)) ctx.addIssue({ code: "custom", path: [key], message: "Keys must be sermon IDs" });
    }
  });

/**
 * Reads the corrections file. A missing default file means no corrections;
 * a missing file that was named explicitly, or an invalid one, is an error.
 */
export function loadEvalCorrections(file?: string): EvalCorrections {
  const target = file ?? DEFAULT_EVAL_CORRECTIONS_FILE;
  if (!fs.existsSync(target)) {
    if (file) throw new Error(`Eval corrections file not found: ${file}`);
    return {};
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(target, "utf8"));
  } catch (e) {
    throw new Error(`Eval corrections file ${target} is not valid JSON: ${(e as Error).message}`);
  }
  const parsed = correctionsSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Eval corrections file ${target} is invalid: ${issues}`);
  }
  return Object.fromEntries(Object.entries(parsed.data).map(([id, v]) => [Number(id), v]));
}
