import { describe, expect, it } from "vitest";
import { countIds, idTable, parseDurations, parseIdSeconds, parseJavaScenarioSeconds, updateTable } from "./update-server-test-durations.ts";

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

  it("counts the scenario IDs a sharded suite ran", () => {
    expect(countIds([
      "2026-12-20T00:10:01.4Z    \x1b[32m✓\x1b[39m scenario convert/effects \x1b[2m(2)\x1b[22m",
      "2026-12-20T00:10:01.4Z      ✓ java matches the golden data 11013ms",
      "2026-12-20T00:10:01.4Z    ✓ scenario scores/a (1)",
    ].join("\n"))).toEqual({ scenarios: 2, playtest: 0 });
    expect(countIds([
      "2026-12-20T00:08:01.1Z    ✓ playtest maps (13)",
      "2026-12-20T00:08:01.1Z      ✓ execute-conditions comparison fixtures survive random ticks 8819ms",
      "2026-12-20T00:08:01.1Z      \x1b[33m\x1b[2m✓\x1b[22m\x1b[39m convert/effects: buttons survive conversion and pressing them matches Java\x1b[33m 12270\x1b[2mms",
    ].join("\n"))).toEqual({ scenarios: 0, playtest: 1 });
  });

  it("sums the scenario Java checks, ignoring skipped ones and BE checks (#1331)", () => {
    expect(parseJavaScenarioSeconds([
      "2026-12-23T13:54:40.5Z  ✓ packages/bridge/src/scenario/scenarios.servers.test.ts (18 tests) 304174ms",
      "2026-12-23T13:54:40.5Z      ✓ java matches the golden data 10926ms",
      "2026-12-23T13:54:40.5Z      ✓ bedrock matches the golden data 15412ms",
      "2026-12-23T13:54:40.5Z      \x1b[33m\x1b[2m✓\x1b[22m\x1b[39m java matches the golden data\x1b[33m 13074\x1b[2mms\x1b[22m\x1b[39m",
      "2026-12-23T13:54:40.5Z      ↓ java matches the golden data（PR で Java 側の前提が変わらないため省略。#1331）",
    ].join("\n"))).toEqual({ seconds: 24, count: 2 });
  });

  it("reads per-ID seconds without retried cases and takes the median of the runs (#1226)", () => {
    const first = parseIdSeconds([
      "2026-12-23T19:37:53.6Z    ✓ scenario scores/a (2)",
      "2026-12-23T19:37:53.6Z      \x1b[33m\x1b[2m✓\x1b[22m\x1b[39m java matches the golden data\x1b[33m 10411\x1b[2mms\x1b[22m\x1b[39m",
      "2026-12-23T19:37:53.6Z      ✓ bedrock matches the golden data 15573ms",
      "2026-12-23T19:37:53.6Z    ✓ scenario scores/b (2)",
      "2026-12-23T19:37:53.6Z      ✓ java matches the golden data 90000ms (retry x1)",
      "2026-12-23T19:37:53.6Z      ↓ bedrock matches the golden data",
      "2026-12-23T19:37:53.6Z      ✓ convert/x: buttons survive conversion and pressing them matches Java 22624ms",
    ].join("\n"));
    expect(first).toEqual({ java: new Map([["scores/a", 10.411]]), bedrock: new Map([["scores/a", 15.573]]), playtest: new Map([["convert/x", 22.624]]) });
    const run = (java: number) => ({ java: new Map([["scores/a", java], ["scores/b", 0.4], ["removed", 9]]), bedrock: new Map([["scores/a", 15]]), playtest: new Map<string, number>() });
    expect(idTable([first, run(12), run(80)], ["scores/b", "scores/a", "scores/new"], ["convert/x", "convert/new"])).toEqual({
      scenarios: { "scores/a": { seconds: 27, javaSeconds: 12 }, "scores/b": { seconds: 1, javaSeconds: 1 } },
      playtest: { "convert/x": { seconds: 23 } },
    });
  });

  it("takes the median, keeps settings, drops removed files and rejects unmeasured ones", () => {
    const table = { defaultSeconds: 60, targetSeconds: 300, idSeconds: { scenarios: 30, playtest: 20 }, scenarioJavaSeconds: 12, ids: { scenarios: {}, playtest: {} }, files: { a: { seconds: 5, solo: true }, removed: { seconds: 9 } } };
    const runs = [new Map([["a", 10]]), new Map([["a", 90], ["b", 7]]), new Map([["a", 20]])];
    expect(updateTable(table, ["b", "a"], runs)).toEqual({ ...table, files: { a: { seconds: 20, solo: true }, b: { seconds: 7 } } });
    expect(() => updateTable(table, ["a", "new"], runs)).toThrow("No measured duration: new");
    // 計測専用の PoC は、実測がなければ今の値を残す。表にもなければエラーにする
    const old = { ...table, files: { ...table.files, poc: { seconds: 40 } } };
    expect(updateTable(old, ["a", "poc"], runs, ["poc"]).files).toEqual({ a: { seconds: 20, solo: true }, poc: { seconds: 40 } });
    expect(updateTable(old, ["poc"], [new Map([["poc", 50]])], ["poc"]).files).toEqual({ poc: { seconds: 50 } });
    expect(() => updateTable(table, ["a", "poc"], runs, ["poc"])).toThrow("No measured duration: poc");
  });
});
