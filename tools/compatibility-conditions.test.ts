import { fileURLToPath } from "node:url";
import { predicateProblems, readPredicate, runtimeConditions, runtimeTriggers } from "@je2be/core";
import { expect, it } from "vitest";
import { conditionsIn, conditionVerdicts, triggerVerdicts } from "./compatibility-conditions.ts";

const root = fileURLToPath(new URL("../", import.meta.url));

it("gives every condition and trigger the runtime evaluates a measured verdict with its gaps (#582)", () => {
  const conditions = conditionVerdicts(root, "26.3"), triggers = triggerVerdicts(root, "26.3", "1.26.66.1");
  expect([...conditions.keys()]).toEqual(runtimeConditions.map(name => `minecraft:${name}`));
  expect([...triggers.keys()]).toEqual(["impossible", ...runtimeTriggers].map(name => `minecraft:${name}`));
  for (const verdict of [...conditions.values(), ...triggers.values()]) {
    expect(verdict).toMatchObject({ method: "runtime", implementation: "partial", evidence: { confidence: "measured" } });
  }
  expect(conditions.get("minecraft:entity_properties")?.loss?.join()).toContain("type_specific");
});

it("reads nested conditions, references and legacy keys from scenario predicates", () => {
  expect([...conditionsIn([{ type: "minecraft:all_of", terms: ["probe:a", { condition: "inverted", term: { condition: "minecraft:random_chance", chance: 0 } }] }])])
    .toEqual(["minecraft:all_of", "minecraft:reference", "minecraft:inverted", "minecraft:random_chance"]);
});

it("keeps conditions outside the list unsupported", () => {
  for (const name of ["match_tool", "weather_check", "time_check", "killed_by_player"]) {
    expect(predicateProblems(readPredicate({ condition: `minecraft:${name}` }))).toEqual([`unsupported condition minecraft:${name}`]);
  }
});
