import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { checkBedrockBaseline, readBedrockBaseline } from "./bedrock-baseline.ts";

const baseline = { matched: ["stable"], unmatched: { pending: [509], unowned: null } };
const section = (passed = true) => ({ id: "test", checkpoints: [
  { id: "stable", comparison: { passed } },
  { id: "pending", comparison: { passed: false } },
  { id: "unowned", comparison: { passed: false } },
] });

it("keeps a baseline for each of the nine sections and all 237 checkpoints", () => {
  const baseline = readBedrockBaseline();
  expect(Object.keys(baseline).sort()).toEqual(["advancements", "blocks", "circuits", "click-ui", "data-room", "entities", "players", "progress", "reward-room"]);
  expect(Object.values(baseline).reduce((n, b) => n + b.matched.length + Object.keys(b.unmatched).length, 0)).toBe(237);
});

it("rejects a regression with the checkpoint ID and comparison details", () => {
  expect(() => checkBedrockBaseline(section(false), baseline)).toThrow(/一致点が退行: stable/);
});

it("accepts known failures and reports newly matched checkpoints without failing", () => {
  expect(checkBedrockBaseline(section(), baseline)).toEqual([]);
  const gained = section();
  gained.checkpoints[1]!.comparison.passed = true;
  expect(checkBedrockBaseline(gained, baseline)).toEqual(["pending"]);
});

it("rejects missing, unregistered and duplicate IDs and invalid ownership", () => {
  const missing = section();
  missing.checkpoints.shift();
  expect(() => checkBedrockBaseline(missing, baseline)).toThrow("観測が欠落: stable");
  const added = section();
  added.checkpoints.push({ id: "new", comparison: { passed: true } });
  expect(() => checkBedrockBaseline(added, baseline)).toThrow("基準に未登録: new");
  const duplicate = section();
  duplicate.checkpoints.push(duplicate.checkpoints[0]!);
  expect(() => checkBedrockBaseline(duplicate, baseline)).toThrow("観測 ID の重複");
  expect(() => checkBedrockBaseline(section(), { ...baseline, matched: ["stable", "pending"] })).toThrow("基準 ID の重複");
  expect(() => checkBedrockBaseline(section(), { ...baseline, unmatched: { pending: [], unowned: null } })).toThrow("受け持ちは");
});

for (const [id, entry] of Object.entries(readBedrockBaseline())) {
  it(`${id}: classifies every Java checkpoint and protects the recorded matches`, () => {
    const [java] = JSON.parse(readFileSync(new URL(`./${id}.java.json`, import.meta.url), "utf8")) as [{ checkpoints: { id: string }[] }];
    const actual = { id, checkpoints: java.checkpoints.map(p => ({ id: p.id, comparison: { passed: entry.matched.includes(p.id) } })) };
    expect(checkBedrockBaseline(actual, entry)).toEqual([]);
    expect(entry.matched.length).toBeGreaterThan(0);
    actual.checkpoints.find(p => p.id === entry.matched[0])!.comparison.passed = false;
    expect(() => checkBedrockBaseline(actual, entry)).toThrow(`一致点が退行: ${entry.matched[0]}`);
  });
}
