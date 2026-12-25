import { expect, it } from "vitest";
import type { ProfileMode, SmokeStats, TickProfile } from "../packages/bridge/src/probe-contract.ts";
import { markdown, splitLines, type ProfileRun } from "./tick-profile.ts";

const run = (mode: ProfileMode, round: number, profile: TickProfile): ProfileRun => ({
  mode, round, player: false, load: "0.1",
  observation: {
    profile, stats: { functions: 3, started: { startup: 0, load: 0, tick: 2 }, runTick: { ticks: 10, median: 60, p95: 70, max: 80, over50: 10 }, withCommit: { ticks: 10, median: 61, p95: 71, max: 81, over50: 10 }, window: { ms: 650, ticks: 10 } } as SmokeStats,
  } as ProfileRun["observation"],
});

it("splits runTick by part and by function without counting anything twice", () => {
  const { parts, functions } = splitLines({ "a:b core": [100, 0], "a:b host:entities[tags]": [40, 20], "a:c host:entities[tags]": [10, 10], "- session": [50, 0] }, 10);
  expect(Object.fromEntries(parts)).toEqual({ core: [10, 0], "host:entities[tags]": [5, 3], session: [5, 0] });
  expect(Object.fromEntries(functions)).toEqual({ "a:b": { total: 14, core: 10 }, "a:c": { total: 1, core: 0 }, "-": { total: 5, core: 0 } });
});

it("reports the range of the rounds, repeated reads, markers and the tick rate", () => {
  const text = markdown([
    run("lines", 1, { lines: { "a:b core": [100, 0] } }), run("lines", 2, { lines: { "a:b core": [120, 0] } }),
    run("calls", 1, { host: { matchBlock: { ms: 10, calls: 100, repeated: 40, repeatedMs: 4, unchanged: 20, unchangedMs: 2, changing: false } },
      api: { "Entity.location": { ms: 20, calls: 50, repeated: 10, repeatedMs: 4, marker: 30, markerMs: 12, core: 5, coreMs: 1 } }, entities: { "je2be:marker": 7 },
      enumerations: [{ kind: "tags", count: 20, withMarkers: 2, withoutMarkers: 1 }] }),
    run("capacity", 1, { capacity: [{ busy: 60, mean: 80, median: 79, p95: 90 }] }),
  ]);
  expect(text).toContain("| lines | なし | 1 | 0.1 | 60 / 70 / 80 | 4.0 | 15.4 | 2 / 3 |");
  expect(text).toContain("| core | 10.00〜12.00 | 0.0 |");
  expect(text).toContain("| matchBlock | 10.00 | 1.00 | 4.00 | 0.40 | 2.00 | 0.20 |");
  expect(text).toContain("| Entity.location | 5.00 | 2.00 | 1.00 | 0.40 | 3.00 | 1.20 | 0.50 | 0.10 |");
  expect(text).toContain("| tags | 1 | 2.00 | 4.00 | 2.00 |");
  expect(text).toContain("| 60 | 80.0 | 79 | 90 | 12.5 |");
});

it("reports the lines that read the same as shares of the ticks without recording (#1518)", () => {
  const text = markdown([run("unchanged", 1, { unchanged: {
    ticks: 10, lines: 100, probeMs: 500, outside: [10, 0, 0], strict: { "same none": [80, 300, 100, 0], changed: [20, 50, 0, 50] }, loose: {}, kept: {}, touchedBy: {},
    subtree: [200, 200, 100], changedBy: {}, diverged: {}, commands: {}, functions: {}, reads: { score: 30 }, checks: { "location / entity": 0.5 },
    timed: { ticks: 10, median: 40, outside: 20, strict: { "same none": [80, 300], changed: [20, 80] }, loose: {}, kept: { "same none": [40, 100] }, tree: [200, 200, 100] },
  } })]);
  expect(text).toContain("- 計測自身を除いた runTick：51.0 ms。計測自身：50.0 ms");
  expect(text).toContain("runTick の中央値 40.0 ms、平均 40.0 ms（各 10 tick）。");
  expect(text).toContain("| 厳しい | same none | 8.0 | 30.00 | 75.0 |");
  expect(text).toContain("| 厳しい | 呼び出した先まで全部 same none | | 20.00 | 50.0 |");
  expect(text).toContain("| 書き込みなし | same none | 4.0 | 10.00 | 25.0 |");
  expect(text).toContain("| score | 3.0 |");
});
