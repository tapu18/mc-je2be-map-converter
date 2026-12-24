import { expect, it } from "vitest";
import { compare, markdown, recordFailure, type Observation, type Report } from "./smoke-corpus.ts";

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
