import { describe, expect, it } from "vitest";
import { parseDurations, updateTable } from "./update-server-test-durations.ts";

describe("server test duration table", () => {
  it("reads per-file results from a CI log, including skipped files", () => {
    const log = [
      "2026-12-12T14:00:00.0Z stdout | poc/a/a.servers.test.ts > case (1 test) 5ms",
      "2026-12-12T14:00:00.0Z  \x1b[32m✓\x1b[39m poc/a/a.servers.test.ts \x1b[2m(\x1b[22m\x1b[2m2 tests\x1b[22m\x1b[2m)\x1b[22m\x1b[33m 82699\x1b[2mms\x1b[22m\x1b[39m",
      "2026-12-12T14:00:00.0Z      ✓ case 80000ms",
      "2026-12-12T14:00:00.0Z  ✓ poc/b/b.servers.test.ts (24 tests | 1 skipped) 18ms",
      "2026-12-12T14:00:00.0Z  ↓ poc/c/c.servers.test.ts (1 test | 1 skipped)",
    ].join("\n");
    expect([...parseDurations(log)]).toEqual([["poc/a/a.servers.test.ts", 83], ["poc/b/b.servers.test.ts", 1], ["poc/c/c.servers.test.ts", 1]]);
  });

  it("takes the median, keeps settings, drops removed files and rejects unmeasured ones", () => {
    const table = { defaultSeconds: 60, targetSeconds: 300, files: { a: { seconds: 5, solo: true }, removed: { seconds: 9 } } };
    const runs = [new Map([["a", 10]]), new Map([["a", 90], ["b", 7]]), new Map([["a", 20]])];
    expect(updateTable(table, ["b", "a"], runs)).toEqual({ ...table, files: { a: { seconds: 20, solo: true }, b: { seconds: 7 } } });
    expect(() => updateTable(table, ["a", "new"], runs)).toThrow("No measured duration: new");
  });
});
