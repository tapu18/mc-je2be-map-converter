import { expect, it } from "vitest";
import { executeCommand, nbt, parseSnbt, readPredicate, RuntimeState, type EquippedItem, type ExecutionHost, type NbtCompound, type RuntimeEntity } from "@je2be/core";
import { getNbtPath } from "@je2be/core/host";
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
    offhand: item("arrow"), head: {...item("diamond_helmet"), components: nbt.compound({"minecraft:damage": nbt.int(0)})},
  }}, {});
});

/** Run functions of a scenario on a host that stands for its world, and compare every score with Java. */
function runFunctions(id: string, host: ExecutionHost, functions: string[], before: (name: string, state: RuntimeState) => void = () => {}) {
  const scenario = loadScenarios().find(s => s.id === id)!, parse = selectorParser();
  const state = new RuntimeState(host);
  const entityTypes = {"minecraft:undead": ["minecraft:zombie"], "probe:farm": ["minecraft:pig", "minecraft:cow"]};
  state.predicates.entityTypeTags = {tags: new Map(Object.entries(entityTypes).map(([tag, types]) => [tag, new Set(types)])), aliases: new Map()};
  for (const [id, raw] of Object.entries(scenario.datapack!.predicates!)) state.predicates.definitions.set(id, JSON.parse(JSON.stringify(readPredicate(raw))));
  for (const line of scenario.setup.filter(line => line.startsWith("scoreboard objectives"))) executeCommand(state, parse(line));
  for (const name of functions) {
    // The clock is the host's, and Bedrock runs `time set` itself.
    state.functions.set(name, scenario.datapack!.functions[name]!.filter(line => !line.startsWith("time set")).map(parse));
    before(name, state);
    expect(executeCommand(state, parse(`function ${name}`))).toEqual({success: false, error: "no result"});
  }
  return {scores: Object.fromEntries(state.scores.objectives.get("r")!), golden: readGolden(scenario)!.state.scores!.r!};
}
const at = (entity: RuntimeEntity, position: [number, number, number]): RuntimeEntity => ({...entity, position});

it("matches Java's slots, type_specific and XpLevel predicates (#914)", () => {
  const player: RuntimeEntity = {...probe("player", "player", "", "Probe"), gamemode: "adventure", level: 7};
  const near = at(probe("near", "armor_stand", "near"), [8.5, -59, 14.5]), click = at(probe("click", "interaction", "click"), [12.5, -59, 8.5]);
  const inventory: Record<number, EquippedItem> = {0: item("feather"), 8: item("carrot_on_a_stick", 1, '{"minecraft:custom_data":{Tags:["skill","1"]}}'), 9: item("arrow", 4),
    10: item("diamond_sword"), 11: item("golden_hoe", 1, '{"minecraft:enchantment_glint_override":1b}')};
  const gear: Record<string, Record<string, EquippedItem>> = {player: {mainhand: inventory[0]!, offhand: item("shield"), head: item("diamond_helmet")}, stand: {head: item("diamond_helmet")}};
  let seen: string | undefined;
  const entities = [player, near, click, probe("stand", "armor_stand", "gear"), probe("pig", "pig", "fx"), probe("marker", "marker", "inert")];
  const views = {stand: "near", glass: undefined, web: "near", slab: "near", water: "near", wall: undefined, click: "click", away: undefined, above: undefined};
  const {scores, golden} = runFunctions("datapack/predicate-player-state", {entities: () => entities, readBlock: () => undefined, relatedEntities: () => [],
    readEntitySlot: (id, slot) => id !== "player" || typeof slot === "number" && slot >= 36 ? {exists: false} : {exists: true, ...(typeof slot === "number" && inventory[slot] && {item: inventory[slot]})},
    readEntityEquipment: (id, slot) => ({living: id !== "marker", ...(gear[id]?.[slot] && {item: gear[id][slot]})}),
    readEntityItemNbt: (_id, path) => ({ok: true, values: getNbtPath(nbt.compound({"Inventory": nbt.list("compound", Object.entries(inventory).map(([slot, {id, count, components}]) =>
      nbt.compound({Slot: nbt.byte(Number(slot)), id: nbt.string(id!), count: nbt.int(count!), components: components!})))}), path)}),
    lookedAtEntity: () => seen === undefined ? {} : {entity: seen},
  }, ["probe:run", ...Object.keys(views).map(view => "probe:view_" + view)], name => { seen = views[name.slice("probe:view_".length) as keyof typeof views]; });
  expect(scores).toEqual(golden);
});

it("matches Java's entity type tag, PickupDelay, display text and custom_name predicates (#914)", () => {
  const player = probe("player", "player", "", "Probe"), zombie = at(probe("zombie", "zombie", "undead"), [8.5, -59, 12.5]);
  const entities = [player, zombie, probe("pig", "pig", "rider"), probe("text", "text_display", "td"), probe("styled", "text_display", "styled"), probe("drop", "item", "drop")];
  const named = {...item("stick"), components: nbt.compound({"je2be:name_tag": nbt.string("§f§r§6§lTrader")})};
  const {scores, golden} = runFunctions("datapack/predicate-entity-fields", {entities: () => entities, readBlock: () => undefined,
    readEntityEquipment: (_id, slot) => ({living: true, ...(slot === "mainhand" && {item: named})}), lookedAtEntity: () => ({entity: "zombie"}),
    readEntityField: (_id, key) => key === "PickupDelay" ? {value: nbt.short(32767)} : undefined,
    readDisplayNbt: id => parseSnbt(id === "text" ? '{text:"\ue033"}' : '{text:{text:"a",color:"red"}}') as NbtCompound,
  }, ["probe:run"]);
  expect(scores).toEqual(golden);
});

it("matches Java's fluid, offset, int_value_check and time_check predicates (#914)", () => {
  const fluids: Record<string, string> = {"10,10": "water", "13,10": "flowing_water", "10,14": "lava", "18,14": "water"};
  const times = [6000, 13000, 23500];
  let timeOfDay = 0;
  const scenario = loadScenarios().find(s => s.id === "datapack/predicate-location-state")!;
  const host: ExecutionHost = {entities: () => [], worldTime: () => ({timeOfDay, day: 0}), readFluid: (_dimension, [x, y, z]) => `minecraft:${y === -59 && fluids[`${x},${z}`] || "empty"}`,
    readBlock: (_dimension, [x, y]) => ({kind: "block", tag: false, states: {}, id: x === 24 && y === -55 ? "minecraft:gold_block" : "minecraft:air"})};
  const {scores, golden} = runFunctions("datapack/predicate-location-state", host, ["probe:run"], (_name, state) => {
    const parse = selectorParser();
    for (timeOfDay of times) for (const line of scenario.datapack!.functions["probe:time"]!) if (line.startsWith("execute") && line.includes(`_${timeOfDay} `)) executeCommand(state, parse(line));
  });
  expect(scores).toEqual(golden);
});
