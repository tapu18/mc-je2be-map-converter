import { expect, it } from "vitest";
import { executeCommand, nbt, parseSnbt, readPredicate, RuntimeState, type EquippedItem, type NbtCompound, type RuntimeEntity } from "@je2be/core";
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

const item = (id: string, count = 1, components = "{}"): EquippedItem => ({id: `minecraft:${id}`, count, components: parseSnbt(components) as NbtCompound});

/** Load a scenario's datapack onto the host and run its probes; `probe:prepare` sets up the world, which `gear` and `effects` stand for. */
function runProbes(id: string, entities: RuntimeEntity[], gear: Record<string, Record<string, EquippedItem>>, effects: Record<string, {amplifier: number; duration: number}>, scores: [string, string, number][] = []) {
  const scenario = loadScenarios().find(s => s.id === id)!;
  const parse = selectorParser();
  const living = (id: string) => entities.find(e => e.id === id)!.type !== "minecraft:marker";
  const state = new RuntimeState({entities: () => entities, readBlock: () => undefined,
    readEntityEffect: (id, effect) => id === "pig" && effects[effect] ? {effect: effects[effect]} : {},
    readEntityEquipment: (id, slot) => ({living: living(id), ...(gear[id]?.[slot] && {item: gear[id][slot]})}),
  });
  // Definitions reach the game as JSON.
  for (const [id, raw] of Object.entries(scenario.datapack!.predicates!)) state.predicates.definitions.set(id, JSON.parse(JSON.stringify(readPredicate(raw))));
  state.functions.set("probe:run", scenario.datapack!.functions["probe:run"]!.map(parse));
  for (const line of scenario.setup.filter(line => line.startsWith("scoreboard objectives"))) executeCommand(state, parse(line));
  for (const [holder, objective, value] of scores) state.scores.set(holder, objective, value);
  expect(executeCommand(state, parse("function probe:run"))).toEqual({success: false, error: "no result"});
  expect(Object.fromEntries(state.scores.objectives.get("r")!)).toEqual(readGolden(scenario)!.state.scores!.r);
}
const probe = (id: string, type: string, tag: string, name?: string): RuntimeEntity => ({id, type: `minecraft:${type}`, ...(name && {name}), tags: [tag],
  dimension: "minecraft:overworld", position: [8.5, -59, 8.5], rotation: [0, 0], eyeHeight: 1});

it("matches Java's equipment, effects and entity_scores predicates (#582)", () => {
  runProbes("datapack/predicate-entity-state",
    [probe("player", "player", "", "Probe"), probe("villager", "villager", "gear"), probe("stand", "armor_stand", "gear"), probe("pig", "pig", "fx"), probe("marker", "marker", "inert")],
    {player: {mainhand: item("carrot_on_a_stick", 1, '{"minecraft:custom_data":{Tags:["skill","0"],flag:1b,n:1,name:"x"}}'), offhand: item("arrow", 3), head: item("carved_pumpkin")},
      villager: {mainhand: {id: "minecraft:feather", count: 3}}, stand: {head: {id: "minecraft:diamond_helmet", count: 1}}},
    {"minecraft:speed": {amplifier: 1, duration: 5990}, "minecraft:resistance": {amplifier: 0, duration: -1}, "minecraft:hero_of_the_village": {amplifier: 0, duration: 5990}},
    [["pig", "s", 5], ["Probe", "s", 8], ["#low", "s", 5], ["#high", "s", 7], ["pig", "q", 5]]);
});

it("matches Java's custom_model_data and damage equipment predicates (#582)", () => {
  runProbes("datapack/predicate-item-components", [probe("stand", "armor_stand", "gear")], {stand: {
    mainhand: item("warped_fungus_on_a_stick", 1, '{"minecraft:custom_model_data":{strings:["4"],floats:[2f]},"minecraft:damage":10}'),
    offhand: item("stick"), head: {...item("diamond_helmet"), components: nbt.compound({"minecraft:damage": nbt.int(0)})},
  }}, {});
});
