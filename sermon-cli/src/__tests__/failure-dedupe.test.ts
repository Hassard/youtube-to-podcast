import { describe, it, expect } from "vitest";
import {
  failureSignature,
  parseFailureState,
  shouldNotifyFailure,
  recordFailure,
} from "../services/failure-dedupe";

describe("failureSignature", () => {
  it("ignores digits and spacing so the same error matches across runs", () => {
    expect(failureSignature("connect to database", "timeout after 30s at 10.43.1.5:5432")).toBe(
      failureSignature("connect to database", "timeout  after 45s at 10.43.9.9:5432")
    );
  });

  it("differs by step and by message", () => {
    const a = failureSignature("connect to database", "auth failed");
    expect(a).not.toBe(failureSignature("analyse with Claude", "auth failed"));
    expect(a).not.toBe(failureSignature("connect to database", "connection refused"));
  });

  it("uses only the first non-empty line", () => {
    expect(failureSignature("s", "\nboom\nstack 1")).toBe(failureSignature("s", "boom\nstack 2"));
  });

  it("is a short hash, never the error text", () => {
    expect(failureSignature("s", "password=hunter2")).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("shouldNotifyFailure / recordFailure", () => {
  const sig = "abc";

  it("notifies the first time on a Sunday, then stays quiet", () => {
    expect(shouldNotifyFailure(null, "2026-11-22", sig, false)).toBe(true);
    const state = recordFailure(null, "2026-11-22", sig);
    expect(shouldNotifyFailure(state, "2026-11-22", sig, false)).toBe(false);
  });

  it("always notifies on the final attempt", () => {
    const state = recordFailure(null, "2026-11-22", sig);
    expect(shouldNotifyFailure(state, "2026-11-22", sig, true)).toBe(true);
  });

  it("notifies a different failure straight away", () => {
    const state = recordFailure(null, "2026-11-22", sig);
    expect(shouldNotifyFailure(state, "2026-11-22", "other", false)).toBe(true);
    expect(recordFailure(state, "2026-11-22", "other").notified).toEqual([sig, "other"]);
  });

  it("starts fresh on a new Sunday", () => {
    const old = recordFailure(null, "2026-11-15", sig);
    expect(shouldNotifyFailure(old, "2026-11-22", sig, false)).toBe(true);
    expect(recordFailure(old, "2026-11-22", sig)).toEqual({ sunday: "2026-11-22", notified: [sig] });
  });

  it("doesn't record the same signature twice", () => {
    const s = recordFailure(recordFailure(null, "d", sig), "d", sig);
    expect(s.notified).toEqual([sig]);
  });
});

describe("parseFailureState", () => {
  it("parses valid state and rejects junk", () => {
    expect(parseFailureState('{"sunday":"2026-11-22","notified":["a",1]}')).toEqual({ sunday: "2026-11-22", notified: ["a"] });
    expect(parseFailureState(null)).toBeNull();
    expect(parseFailureState("not json")).toBeNull();
    expect(parseFailureState('{"sunday":1}')).toBeNull();
  });
});
