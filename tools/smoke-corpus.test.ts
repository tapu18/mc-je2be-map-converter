import { expect, it } from "vitest";
import { compare, markdown, recordFailure, tickBreakdown, type Observation, type Report } from "./smoke-corpus.ts";

const byPhase = <T>(make: () => T) => ({startup: make(), load: make(), tick: make()});

function report(records: string[], reasons = true): Report {
  const bedrock: Observation = {
    loaded: true, packStarted: true, loadCompleted: true, observationCompleted: true, ticks: 600, contentErrors: 0,
    errors: byPhase(() => ({})), failedLines: byPhase(() => ({})), ...(reasons && {failureReasons: byPhase(() => ({}))}),
    tickTag: true, repeatObserved: false,
  };
  for (const record of records) recordFailure(bedrock, record.split(" "));
  return {schemaVersion: 1, ticks: 600, works: [{map: 0, archive: "ok", worlds: [{world: 0, conversion: "ok", warnings: {}, bedrock}]}]};
}

it("reports failures by phase, code and reason with the share of other (#1283)", () => {
  const result = report([
    "line tick 1 COMMAND_FAILED 6 4",
    "reason tick COMMAND_FAILED unloaded_position 2 1", "reason tick COMMAND_FAILED unloaded_position 1 0",
    "reason tick COMMAND_FAILED no_entity 2 2", "reason tick COMMAND_FAILED other 1 1",
  ]);
  expect(result.works[0]!.worlds[0]!.bedrock!.failureReasons!.tick).toEqual({COMMAND_FAILED: {
    unloaded_position: {events: 3, lines: 1}, no_entity: {events: 2, lines: 2}, other: {events: 1, lines: 1},
  }});
  const text = markdown(result);
  expect(text).toContain("（`other`）：失敗行 1 / 4（25.0%）、発生回数 1 / 6（16.7%）");
  expect(text).toContain("| 観測の作り方による | 1 | 3 |");
  expect(text).toContain("| tick | COMMAND_FAILED | no_entity | Java でも起きる | 2 | 2 |");
});

it("puts the unclassified warnings of each work at the top (#1301)", () => {
  const result = report([]);
  const world = result.works[0]!.worlds[0]!;
  const top = () => markdown(result).split("\n")[2];
  expect(top()).toBe("分類できない警告（`UNCLASSIFIED`）：合計 0 件。");
  result.works.push({map: 1, archive: "ok", worlds: [{...world, warnings: {UNCLASSIFIED: 2, ENTITY_NAME: 5}}, {...world, world: 1, warnings: {UNCLASSIFIED: 1}}]},
    {map: 2, archive: "no_world", worlds: []}, {map: 3, archive: "ok", worlds: [world, {...world, conversion: "failed", warnings: null, bedrock: null}]});
  expect(top()).toBe("分類できない警告（`UNCLASSIFIED`）：合計 3 件（作品 1＝3 件）。変換レポートの規則を足す。変換レポートのないワールドがある作品：2、3。");
});

it("keeps anything but fixed names out of the report", () => {
  const result = report([
    "reason tick COMMAND_FAILED secret:id 1 1", "reason tick secret:code other 1 1", "reason secret other other 1 1",
    "reason tick COMMAND_FAILED toString 1 1", "reason tick COMMAND_FAILED other secret 1", "line tick secret COMMAND_FAILED 1 1",
  ]);
  expect(result).toEqual(report([]));
  expect(markdown(result)).not.toContain("secret");
});

it("compares reasons with the previous run, but not with a report that had none", () => {
  const current = report(["reason tick COMMAND_FAILED other 5 2"]);
  const key = "0.worlds.0.bedrock.failureReasons.tick.COMMAND_FAILED.other.lines";
  const change = (previous: Report) => compare(previous, current).changed.find(item => item.key.endsWith(key));
  expect(change(report(["reason tick COMMAND_FAILED other 5 3"]))).toMatchObject({before: 3, after: 2, delta: -1});
  expect(change(report([]))).toMatchObject({before: 0, after: 2, delta: 2});
  // A code that failed in only one of two measured runs counts as 0 in the other.
  expect(compare(report([]), report(["line tick 1 COMMAND_FAILED 5 2"])).changed).toContainEqual(
    {key: "0.worlds.0.bedrock.failedLines.tick.fn-1.COMMAND_FAILED.lines", before: 0, after: 2, delta: 2});
  expect(change(report([], false))).toMatchObject({before: null, after: 2, delta: null});
});

it("reports tick times of both runs and breaks down only the slow ones (#1302)", () => {
  const result = report([]), row = result.works[0]!.worlds[0]!;
  const stats = (median: number): NonNullable<Observation["stats"]> => ({
    functions: 1, started: {startup: 0, load: 0, tick: 1}, advancements: {defined: 0, completed: 0}, maxBranches: 1, branchBudget: 10000,
    runTick: {ticks: 10, median, p95: median + 5, max: median + 9, over50: median > 50 ? 10 : 0},
    withCommit: {ticks: 10, median: median + 1, p95: median + 6, max: median + 10, over50: median > 50 ? 10 : 0},
    window: {ms: 1000, ticks: 10},
    stages: {"syncScores": [10, 10], "execute": [600, 10], "execute>host:entities": [300, 40]},
    hostByFunction: {"fn-1 entities": [100, 10], "fn-2 entities": [200, 30], "fn-1 runNative": [50, 20]},
  });
  row.bedrock!.stats = stats(20);
  row.bedrockPlayer = {...row.bedrock!, stats: stats(60), player: {spawned: true, inventory: null, candidates: null, clicks: [], clicksCompleted: false}};
  expect(tickBreakdown(stats(60))).toEqual([
    {name: "entities", ms: 30, calls: 4}, {name: "runNative", ms: 5, calls: 2}, {name: "ホスト操作の外（解釈など）", ms: 26, calls: null}]);
  const text = markdown(result);
  expect(text).toContain("| 0 | 0 | なし | 1 / 1 | 10 | 20 / 25 / 29 | 0 | 21 / 26 / 30 | 0 | 10.0 |");
  expect(text).toContain("| 0 | 0 | あり | 1 / 1 | 10 | 60 / 65 / 69 | 10 | 61 / 66 / 70 | 10 | 10.0 |");
  expect(text).toContain("| 0 | 0 | あり | entities | 30.0 | 4.0 |");
  expect(text).not.toContain("| 0 | 0 | なし | entities");
  const {changed, stable} = compare(result, result);
  expect(changed).toEqual([]);
  expect(stable.some(key => key.endsWith("bedrockPlayer.stats.runTick.median"))).toBe(true);
  expect(stable.some(key => key.includes("hostByFunction"))).toBe(false);
});
