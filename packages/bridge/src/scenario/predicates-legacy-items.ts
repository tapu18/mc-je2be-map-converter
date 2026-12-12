import { parseSnbt, PredicateState, readPredicate, type EquippedItem, type NbtCompound, type RuntimeEntity } from "@je2be/core";
import type { Scenario } from "./types.ts";

// Item `nbt` predicates of Java 1.20.4 (#582). The runtime holds the stacks as converted components.
const stacks: Record<string, {give: string; item: EquippedItem}> = {
  mainhand: {give: 'weapon.mainhand with carrot_on_a_stick{CustomModelData:1}', item: stack("carrot_on_a_stick", '{"minecraft:custom_model_data":{floats:[1f]}}')},
  offhand: {give: 'weapon.offhand with written_book{diary:1b,Tags:["a","b"]}', item: stack("written_book", '{"minecraft:custom_data":{diary:1b,Tags:["a","b"]}}')},
};
function stack(id: string, components: string): EquippedItem {
  return {id: `minecraft:${id}`, count: 1, components: parseSnbt(components) as NbtCompound};
}
const tests: Record<string, [slot: string, item: Record<string, unknown>]> = {
  model: ["mainhand", {items: ["minecraft:carrot_on_a_stick"], nbt: "{CustomModelData:1}"}],
  model_wrong: ["mainhand", {items: ["minecraft:carrot_on_a_stick"], nbt: "{CustomModelData:2}"}],
  data: ["offhand", {items: ["minecraft:written_book"], nbt: "{diary:1b}"}],
  data_only: ["offhand", {nbt: '{Tags:["a"]}'}],
  data_type: ["offhand", {nbt: "{diary:1}"}],
  data_wrong: ["offhand", {nbt: "{vampirism:1b}"}],
  data_absent: ["mainhand", {nbt: "{diary:1b}"}],
  empty_slot: ["feet", {nbt: "{diary:1b}"}],
};

export function predicatesLegacyItems(): {scenario: Scenario; expected: Record<string, number>} {
  const predicates = Object.fromEntries(Object.entries(tests).map(([name, [slot, item]]) => [`probe:${name}`,
    {condition: "minecraft:entity_properties", entity: "this", predicate: {equipment: {[slot]: item}}}]));
  const state = new PredicateState();
  const stand: RuntimeEntity = {id: "stand", type: "minecraft:armor_stand", tags: [], dimension: "minecraft:overworld", position: [0, 0, 0], rotation: [0, 0], eyeHeight: 1};
  const host = {entities: () => [stand], readBlock: () => undefined,
    readEntityEquipment: (_id: string, slot: string) => ({living: true, ...(stacks[slot] && {item: stacks[slot].item})})};
  const expected = Object.fromEntries(Object.keys(predicates).map(id => {
    state.definitions.set(id, readPredicate(predicates[id], undefined, "1.20.4"));
    const result = state.evaluate(id, {executor: "stand", position: [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"}, host);
    if (typeof result === "string") throw Error(`${id}: ${result}`);
    return [id.slice("probe:".length), Number(result)];
  }));
  return {expected, scenario: {
    description: "1.20.4 item nbt predicates", setup: ["scoreboard objectives add r dummy", "summon armor_stand 8.5 -59 8.5 {Tags:[\"gear\"]}"],
    datapack: {predicates, functions: {"probe:run": [
      ...Object.values(stacks).map(({give}) => `item replace entity @e[tag=gear] ${give}`),
      ...Object.keys(tests).map(name => `execute as @e[tag=gear] store success score ${name} r if predicate probe:${name}`),
    ]}},
    actions: [{ticks: 2}, {run: "function probe:run"}], observe: {scores: ["r"]},
  }};
}
