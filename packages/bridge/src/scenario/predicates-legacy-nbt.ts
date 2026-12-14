import { nbt, parseSnbt, PredicateState, readPredicate, RuntimeState, type EquippedItem, type NbtCompound, type Predicate, type RuntimeEntity } from "@je2be/core";
import { getNbtPath } from "@je2be/core/host";
import type { Scenario } from "./types.ts";

// `nbt` conditions on dropped items with a tag of Java 1.20.4, the same item conditions for equipment, and the location and
// value conditions whose form changed in 1.20.5 or later (#914).

const name = '{"text":"Diary(0/9)","italic":false,"color":"white"}';
const named = (text: string) => `{display:{Name:'${text}'}}`;
/** Each stack as Java 1.20.4 writes it and as the Bedrock runtime holds it. Stackable items cannot hold custom data there (#966). */
export const legacyStacks = {
  sword: {java: '{id:"minecraft:diamond_sword",Count:1b,tag:{boss:1b,z:2}}', id: "minecraft:diamond_sword", components: '{"minecraft:custom_data":{boss:1b,z:2}}'},
  rod: {java: '{id:"minecraft:carrot_on_a_stick",Count:1b,tag:{CustomModelData:101,k:1b}}', id: "minecraft:carrot_on_a_stick", components: '{"minecraft:custom_model_data":{floats:[101f]},"minecraft:custom_data":{k:1b}}'},
  stick: {java: `{id:"minecraft:stick",Count:3b,tag:${named(name)}}`, id: "minecraft:stick", count: 3, nameTag: "§fDiary(0/9)"},
  plain: {java: '{id:"minecraft:feather",Count:1b}', id: "minecraft:feather"},
} satisfies Record<string, {java: string; id: string; count?: number; components?: string; nameTag?: string}>;
const tests: Record<string, string> = {
  key: "{tag:{boss:1b}}", key_id: '{id:"minecraft:diamond_sword",tag:{boss:1b}}', key_other_id: '{id:"minecraft:stick",tag:{boss:1b}}', key_type: "{tag:{boss:1}}",
  model: '{id:"minecraft:carrot_on_a_stick",tag:{CustomModelData:101}}', model_wrong: "{tag:{CustomModelData:102}}", model_data: "{tag:{CustomModelData:101,k:1b}}",
  name: `{tag:${named(name)}}`, name_wrong: `{tag:${named(name.replace("0/9", "1/9"))}}`, name_plain: `{tag:${named('{"text":"Diary(0/9)"}')}}`,
  count: `{Count:3b,tag:${named(name)}}`, count_wrong: "{Count:2b}",
};
const entity = (predicate: unknown) => ({condition: "minecraft:entity_properties", entity: "this", predicate});
const compile = (raw: Record<string, unknown>, version: string): [string, Predicate][] => Object.entries(raw).map(([id, value]) => [id, readPredicate(value, undefined, version)]);
export const legacyItemPredicates = compile(Object.fromEntries(Object.entries(tests).map(([id, stack]) => [id, entity({nbt: `{Item:${stack}}`})])), "1.20.4");
/** The same stacks in a player's inventory. Vanilla servers of that version have no test player, so Java is only compared as `Item`. */
export const legacyInventoryPredicates = compile(Object.fromEntries(Object.entries(tests).map(([id, stack]) => [id, entity({nbt: `{Inventory:[${stack}]}`})])), "1.20.4");

/** Results of the compiled predicates on the converted stacks, which Java 1.20.4 and BDS must both reproduce. */
export function legacyItemResults(): Record<string, boolean> {
  const state = new PredicateState(), results: Record<string, boolean> = {};
  for (const [id, predicate] of legacyItemPredicates) state.definitions.set(id, predicate);
  for (const [stack, value] of Object.entries(legacyStacks)) {
    const {id, count, components, nameTag} = value as {id: string; count?: number; components?: string; nameTag?: string};
    const held = components ? parseSnbt(components) as NbtCompound : nbt.compound({});
    if (nameTag) held.value.set("je2be:name_tag", nbt.string(nameTag));
    const item: RuntimeEntity = {id: "item", type: "minecraft:item", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 0};
    const host = {entities: () => [item], readBlock: () => undefined, readEntityItemNbt: (_id: string, path: Parameters<typeof getNbtPath>[1]) =>
      ({ok: true as const, values: getNbtPath(nbt.compound({Item: nbt.compound({id: nbt.string(id), count: nbt.int(count ?? 1), components: held})}), path)})};
    for (const [test] of legacyItemPredicates) {
      const result = state.evaluate(test, {executor: "item", position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"}, host);
      if (typeof result === "string") throw Error(`${stack} ${test}: ${result}`);
      results[`${stack}_${test}`] = result;
    }
  }
  return results;
}

/** Java 1.20.4's side: the stacks as dropped items, and the named one in the hand of an armor stand. */
export function legacyItemScenario(): {scenario: Scenario; expected: Record<string, number>} {
  const gear = {gear_name: entity({equipment: {mainhand: {items: ["minecraft:stick"], nbt: named(name)}}}), gear_name_wrong: entity({equipment: {mainhand: {nbt: named('{"text":"x"}')}}})};
  const item: EquippedItem = {id: "minecraft:stick", count: 1, components: nbt.compound({"je2be:name_tag": nbt.string("§fDiary(0/9)")})};
  const stand: RuntimeEntity = {id: "stand", type: "minecraft:armor_stand", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1};
  const state = new PredicateState();
  const expected = Object.fromEntries(Object.entries(legacyItemResults()).map(([id, result]) => [id, Number(result)]));
  for (const [id, predicate] of compile(gear, "1.20.4")) {
    state.definitions.set(id, predicate);
    const result = state.evaluate(id, {executor: "stand", position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"},
      {entities: () => [stand], readBlock: () => undefined, readEntityEquipment: () => ({living: true, item})});
    if (typeof result === "string") throw Error(`${id}: ${result}`);
    expected[id] = Number(result);
  }
  const raw = {...Object.fromEntries(Object.entries(tests).map(([id, stack]) => [id, entity({nbt: `{Item:${stack}}`})])), ...gear};
  return {expected, scenario: {
    description: "1.20.4 item tags in predicate nbt",
    setup: ["scoreboard objectives add r dummy", ...Object.entries(legacyStacks).map(([tag, {java}], i) => `summon item ${6 + i * 3}.5 -59 8.5 {Tags:["${tag}"],Item:${java}}`),
      `summon armor_stand 20.5 -59 20.5 {Tags:["gear"],HandItems:[{id:"minecraft:stick",Count:1b,tag:${named(name)}},{}]}`],
    datapack: {predicates: Object.fromEntries(Object.entries(raw).map(([id, value]) => [`probe:${id}`, value])), functions: {"probe:run": [
      ...Object.keys(legacyStacks).flatMap(tag => Object.keys(tests).map(id => `execute as @e[tag=${tag}] store success score ${tag}_${id} r if predicate probe:${id}`)),
      ...Object.keys(gear).map(id => `execute as @e[tag=gear] store success score ${id} r if predicate probe:${id}`),
    ]}},
    actions: [{ticks: 2}, {run: "function probe:run"}], observe: {scores: ["r"]},
  }};
}

const location = (predicate: object, offsetY?: number) => ({condition: "minecraft:location_check", predicate, ...(offsetY !== undefined && {offsetY})});
const score = {type: "minecraft:score", target: {type: "minecraft:fixed", name: "#v"}, score: "s"};
/** Fluid fields, fractional offsets, value_check and time_check, whose result depends on the version that reads them. */
export function legacyLocationScenario(version: string): {scenario: Scenario; expected: Record<string, number>} {
  const gold = {block: {blocks: ["minecraft:gold_block"]}};
  const raw: Record<string, unknown> = {
    fluid: location({fluid: {fluid: "water"}}), tag: location({fluid: {tag: "water"}}), lava: location({fluid: {fluid: "lava"}}), fluids: location({fluid: {fluids: "water"}}),
    up_06: location(gold, 0.6), up_15: location(gold, 1.5), down_05: location(gold, -0.5), down_15: location(gold, -1.5),
    value: {condition: "minecraft:value_check", value: score, range: {min: 5}}, value_over: {condition: "minecraft:value_check", value: score, range: {min: 6}},
    night: {condition: "minecraft:time_check", value: {min: 13000, max: 23000}, period: 24000},
  };
  const at = {water: [10.5, -58.5, 10.5], air: [12.5, -58.5, 10.5], below: [24.5, -55.5, 10.5], inside: [24.5, -54.5, 10.5], above: [24.5, -53.5, 10.5]} satisfies Record<string, [number, number, number]>;
  const runtime = new RuntimeState(), state = runtime.predicates, expected: Record<string, number> = {};
  runtime.scores.addObjective("s");
  runtime.scores.set("#v", "s", 5);
  for (const [id, predicate] of compile(raw, version)) {
    state.definitions.set(id, predicate);
    for (const [place, position] of Object.entries(at)) {
      const result = state.evaluate(id, {position, rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"}, {
        entities: () => [], worldTime: () => ({timeOfDay: 14000, day: 0}), readFluid: (_dimension, [x]) => x === 10 ? "minecraft:water" : "minecraft:empty",
        readBlock: (_dimension, [x, y]) => ({kind: "block", tag: false, states: {}, id: x === 24 && y === -55 ? "minecraft:gold_block" : "minecraft:air"}),
      });
      if (typeof result === "string") throw Error(`${id}: ${result}`);
      expected[`${place}_${id}`] = Number(result);
    }
  }
  return {expected, scenario: {
    description: "location and value conditions of older versions",
    setup: ["scoreboard objectives add r dummy", "scoreboard objectives add s dummy", "scoreboard players set #v s 5", "time set 14000",
      "fill 8 -60 8 14 -58 12 stone", "setblock 10 -59 10 water", "setblock 12 -59 10 air", "setblock 24 -55 10 gold_block"],
    datapack: {predicates: Object.fromEntries(Object.entries(raw).map(([id, value]) => [`probe:${id}`, value])), functions: {
      "probe:run": Object.entries(at).flatMap(([place, position]) => Object.keys(raw).map(id => `execute positioned ${position.join(" ")} store success score ${place}_${id} r if predicate probe:${id}`)),
    }},
    actions: [{ticks: 2}, {run: "function probe:run"}], observe: {scores: ["r"]},
  }};
}
