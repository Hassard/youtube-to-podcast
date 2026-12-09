import crypto from "crypto";

/**
 * Remembers which failures have already been notified for a given Sunday so
 * an error that persists across the hourly runs pushes once (plus the final
 * attempt) instead of every hour. Stored in R2, which is publicly served, so
 * it holds only hashes — never error text.
 */
export interface FailureState {
  sunday: string;
  notified: string[];
}

export const FAILURE_STATE_KEY = "automation/failure-state.json";

/** Stable across runs: ignores digits (timestamps, ports, IDs) and spacing. */
export function failureSignature(step: string, message: string): string {
  const normalized = `${step}\n${message.split("\n").find((l) => l.trim()) ?? ""}`
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return crypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function parseFailureState(raw: string | null): FailureState | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (typeof s?.sunday === "string" && Array.isArray(s?.notified)) {
      return { sunday: s.sunday, notified: s.notified.filter((x: unknown) => typeof x === "string") };
    }
  } catch {
    // corrupt state: treat as none
  }
  return null;
}

export function shouldNotifyFailure(
  state: FailureState | null,
  sunday: string,
  signature: string,
  finalAttempt: boolean
): boolean {
  if (finalAttempt) return true;
  if (!state || state.sunday !== sunday) return true;
  return !state.notified.includes(signature);
}

export function recordFailure(
  state: FailureState | null,
  sunday: string,
  signature: string
): FailureState {
  const base = state && state.sunday === sunday ? state.notified : [];
  return { sunday, notified: base.includes(signature) ? base : [...base, signature] };
}
