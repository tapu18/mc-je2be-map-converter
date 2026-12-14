import { fileURLToPath } from "node:url";
import { predicateProblems, readPredicate, runtimeConditions, runtimeLootEntries, runtimeLootFunctions, runtimeTriggers } from "@je2be/core";
import { expect, it } from "vitest";
import { conditionsIn, conditionVerdicts, lootVerdicts, triggerVerdicts } from "./compatibility-conditions.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

it("gives every condition and trigger the runtime evaluates a measured verdict with its gaps (#582)", () => {
  const conditions = conditionVerdicts(root, "26.3"), triggers = triggerVerdicts(root, "26.3", "1.26.70.3");
  expect([...conditions.keys()]).toEqual(runtimeConditions.map(name => `minecraft:${name}`));
  expect([...triggers.keys()]).toEqual(["impossible", ...runtimeTriggers].map(name => `minecraft:${name}`));
  for (const [id, verdict] of [...conditions, ...triggers]) {
    expect(verdict).toMatchObject({ method: "runtime", implementation: "partial", evidence: { confidence: id === "minecraft:any_block_use" ? "estimated" : "measured" } });
  }
  expect(conditions.get("minecraft:entity_properties")?.loss?.join()).toContain("type_specific");
});

it("reads nested conditions, references and legacy keys from scenario predicates", () => {
  expect([...conditionsIn([{ type: "minecraft:all_of", terms: ["probe:a", { condition: "inverted", term: { condition: "minecraft:random_chance", chance: 0 } }] }])])
    .toEqual(["minecraft:all_of", "minecraft:reference", "minecraft:inverted", "minecraft:random_chance"]);
});

it("keeps conditions outside the list unsupported", () => {
  for (const name of ["match_tool", "weather_check", "float_value_check", "killed_by_player"]) {
    expect(predicateProblems(readPredicate({ condition: `minecraft:${name}` }))).toEqual([`unsupported condition minecraft:${name}`]);
  }
});

it("gives every loot entry and function the runtime evaluates a verdict from the loot scenario (#894)", () => {
  const {entries, functions} = lootVerdicts(root, "26.3", "1.26.70.3");
  expect([...entries.keys()]).toEqual(runtimeLootEntries.map(name => `minecraft:${name}`));
  // set_nbt is gone from the fixed version's registry.
  expect([...functions.keys()]).toEqual(runtimeLootFunctions.filter(name => name !== "set_nbt").map(name => `minecraft:${name}`));
});
