import { expect, it } from "vitest";
import { initPackDataModule, objectiveEntry } from "./init-pack.ts";

it("目的変数を既存パックと同じ長さのタプルにする", () => {
  const scores = [{participant: "#a", score: 1}];
  expect(objectiveEntry({objective: "plain", scores})).toEqual(["plain", [["#a", 1]]]);
  expect(objectiveEntry({objective: "deaths", criterion: "deathCount", scores: []})).toEqual(["deaths", [], "deathCount"]);
  expect(objectiveEntry({objective: "t", criterion: "trigger", scores: []})).toEqual(["t", [], "trigger", []]);
  expect(objectiveEntry({objective: "t", criterion: "trigger", enabled: ["alice"], scores: []})).toEqual(["t", [], "trigger", ["alice"]]);
  const display = {displayName: "Score", slots: ["sidebar"], playerNames: []};
  expect(objectiveEntry({objective: "s", display, scores})).toEqual(["s", [["#a", 1]], null, null, display]);
  expect(objectiveEntry({objective: "s", criterion: "trigger", enabled: ["bob"], display, scores: []})).toEqual(["s", [], "trigger", ["bob"], display]);
});

it("data.js を固定のキー順で書き、省いた値は書かない", () => {
  expect(initPackDataModule({signClicks: [], entities: [], objectives: [["o", []]], macroBlocks: {blocks: [], defaults: {}}})).toBe(
    'export const objectives = [["o",[]]];\nexport const entities = [];\nexport const signClicks = [];\nexport const macroBlocks = {"blocks":[],"defaults":{}};\n');
});
