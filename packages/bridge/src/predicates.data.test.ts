import { expect, it } from "vitest";
import { executeCommand, readPredicate, RuntimeState, type RuntimeEntity } from "@je2be/core";
import { loadScenarios, readGolden } from "./scenario/load.ts";
import { selectorParser } from "./scenario/entity-nbt-selector.ts";

it("matches the Java predicate scenario through the Node execution and selection paths", () => {
  const scenario = loadScenarios().find(s => s.id === "datapack/predicates")!;
  const parse = selectorParser();
  const entities: RuntimeEntity[] = ["cow", "pig"].map((type, i) => ({id: type, type: "minecraft:" + type,
    tags: ["predicate_probe"], dimension: "minecraft:overworld", position: [8.5 + i, -59, 8.5], rotation: [0, 0], eyeHeight: 1}));
  const state = new RuntimeState({entities: () => entities, entityPredicateFlag: () => false,
    readBlock: (_dimension, [x, y, z]) => ({kind: "block", tag: false,
      id: y === -60 && z === 8 && x === 8 ? "minecraft:stone" : y === -60 && z === 8 && x === 9 ? "minecraft:oak_log" : "minecraft:air",
      states: x === 9 ? {axis: "x"} : {}}),
  });
  for (const [id, raw] of Object.entries(scenario.datapack!.predicates!)) state.predicates.definitions.set(id, readPredicate(raw));
  for (const [id, lines] of Object.entries(scenario.datapack!.functions)) state.functions.set(id, lines.map(parse));
  executeCommand(state, parse("scoreboard objectives add r dummy"));
  const result = executeCommand(state, parse("function probe:run"));
  expect(result).toEqual({success: false, error: "no result"});
  expect(Object.fromEntries(state.scores.objectives.get("r")!)).toEqual(readGolden(scenario)!.state.scores!.r);
});
