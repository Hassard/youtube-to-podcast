import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";
import { loadEvalCorrections } from "../services/eval-corrections";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-corrections-"));
const write = (name: string, body: string) => {
  const file = path.join(dir, name);
  fs.writeFileSync(file, body);
  return file;
};
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("loadEvalCorrections", () => {
  it("reads corrections keyed by sermon ID", () => {
    const file = write(
      "ok.json",
      JSON.stringify({ "35": { segments: [{ start: "00:13:15", end: "00:15:50" }], reason: "starts at the announcement" } })
    );
    expect(loadEvalCorrections(file)).toEqual({
      35: { segments: [{ start: "00:13:15", end: "00:15:50" }], reason: "starts at the announcement" },
    });
  });

  it("parses the example file shipped with the repo", () => {
    const example = path.resolve(__dirname, "../../eval-corrections.example.json");
    expect(Object.keys(loadEvalCorrections(example))).toEqual(["35"]);
  });

  it("fails when a named file is missing, invalid JSON or the wrong shape", () => {
    expect(() => loadEvalCorrections(path.join(dir, "missing.json"))).toThrow(/not found/);
    expect(() => loadEvalCorrections(write("bad.json", "{"))).toThrow(/not valid JSON/);
    expect(() => loadEvalCorrections(write("shape.json", '{"x": {"segments": [], "reason": ""}}'))).toThrow(/invalid/);
  });

  it("says which keys are not sermon IDs", () => {
    const entry = '{"segments": [{"start": "00:01:00", "end": "00:02:00"}], "reason": "r"}';
    expect(() => loadEvalCorrections(write("keys.json", `{"35": ${entry}, "abc": ${entry}}`))).toThrow(
      /abc: Keys must be sermon IDs/
    );
  });
});
