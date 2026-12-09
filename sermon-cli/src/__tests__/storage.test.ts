import { describe, it, expect } from "vitest";
import { slugify, keyFromPublicUrl, audioKey } from "../services/storage";

describe("slugify", () => {
  it("lowercases and replaces spaces with hyphens", () => {
    expect(slugify("The Sermon Title")).toBe("the-sermon-title");
  });

  it("removes special characters", () => {
    expect(slugify("John 3:16-21 — The Gospel")).toBe("john-3-16-21-the-gospel");
  });

  it("trims leading and trailing hyphens", () => {
    expect(slugify("  Hello World!  ")).toBe("hello-world");
  });

  it("collapses consecutive non-alnum chars to single hyphen", () => {
    expect(slugify("foo---bar___baz")).toBe("foo-bar-baz");
  });

  it("handles empty string", () => {
    expect(slugify("")).toBe("");
  });

  it("handles already-slugified input", () => {
    expect(slugify("already-a-slug")).toBe("already-a-slug");
  });

  it("removes path traversal characters", () => {
    expect(slugify("../../etc/passwd")).toBe("etc-passwd");
  });
});

describe("keyFromPublicUrl", () => {
  const base = "https://cdn.example.com";

  it("strips the public URL prefix", () => {
    expect(keyFromPublicUrl(`${base}/audio/2026/we-have-access.mp3`, base)).toBe("audio/2026/we-have-access.mp3");
    expect(keyFromPublicUrl(`${base}/audio/2026/a.mp3`, `${base}/`)).toBe("audio/2026/a.mp3");
  });

  it("rejects URLs outside the bucket's public URL", () => {
    expect(keyFromPublicUrl("https://other.example.com/audio/a.mp3", base)).toBeNull();
    expect(keyFromPublicUrl(`${base}.evil.com/audio/a.mp3`, base)).toBeNull();
    expect(keyFromPublicUrl(`${base}/`, base)).toBeNull();
  });

  it("rejects path traversal", () => {
    expect(keyFromPublicUrl(`${base}/audio/../feed.xml`, base)).toBeNull();
    expect(keyFromPublicUrl(`${base}/audio/%2e%2e/feed.xml`, base)).toBeNull();
  });
});

describe("audioKey", () => {
  it("builds the year/slug key with an optional version", () => {
    expect(audioKey("We have access", "2026-11-15 11:00:00")).toBe("audio/2026/we-have-access.mp3");
    expect(audioKey("We have access", "2026-11-15", 2)).toBe("audio/2026/we-have-access-v2.mp3");
  });
});
