import { readLootTable, type LootTable, type MappingLookup } from "@je2be/core";
import { expect, it } from "vitest";
import { bedrockPotTable, resolveSavedLoot, type LootSources } from "./saved-loot.ts";
import type { SavedLootContainer } from "./saved-blocks.ts";

const mappings = {scriptItem: (id: string) => id === "minecraft:unmapped" ? undefined : id} as unknown as MappingLookup;
function sources(raw: Record<string, unknown>): LootSources {
  const readings = Object.entries(raw).map(([id, table]) => [id, readLootTable(table)] as const);
  return {tables: new Map(readings.map(([id, {table}]): [string, LootTable] => [id, table!])), predicates: new Map(),
    problems: new Map(readings.map(([id, {problems}]) => [id, problems])), mappings};
}
const item = (name: string, more: object = {}) => ({type: "item", name, ...more});
const one = (...entries: object[]) => ({pools: [{rolls: 1, entries}]});
const count = (value: unknown) => ({type: "set_count", count: value});
const at = (x: number, block: string, table: string, large = false): SavedLootContainer => ({dimension: "minecraft:overworld", pos: [x, 2, 3], block: `minecraft:${block}`, table, large});

it("leaves tables of the data packs to the runtime and reports the others (#1132)", () => {
  const byPlayer = {type: "entity_properties", entity: "this", predicate: {"minecraft:entity_type": "minecraft:player"}};
  const found = resolveSavedLoot([
    at(1, "chest", "p:ok"), at(2, "chest", "p:none"), at(3, "chest", "minecraft:chests/simple_dungeon"), at(4, "decorated_pot", "minecraft:pots/trial_chambers/corridor"),
    at(5, "chest", "p:ok", true), at(6, "barrel", "p:player"), at(7, "barrel", "p:missing"), at(8, "decorated_pot", "p:ok"), at(9, "decorated_pot", "p:ok"),
    at(10, "decorated_pot", "p:twice"), at(11, "chest", "p:random"), at(12, "chest", "p:dropped"),
  ], sources({
    "p:ok": one(item("stone")), "p:player": one(item("stone", {condition: byPlayer})), "p:missing": one({type: "loot_table", value: "p:none"}),
    "p:twice": {pools: [{rolls: 2, entries: [item("stone")]}]}, "p:random": one(item("stone", {condition: {type: "random_chance", chance: 0.5}})),
    "p:dropped": one(item("stone", {modifier: {type: "enchant_randomly"}})),
  }));
  expect(found.runtime).toEqual([[1, "ok"], [6, "player"], [7, "missing"], [11, "random"], [12, "dropped"]].map(([x, id]) => [`minecraft:overworld ${x} 2 3`, `p:${id}`]));
  expect(found.named.map(({pos}) => pos[0])).toEqual([1, 6, 7, 11, 12]);
  expect(found.pots.map(({pos, table}) => [pos[0], table])).toEqual([
    [4, "loot_tables/pots/trial_chambers/corridor.json"], [8, "loot_tables/je2be/0.json"], [9, "loot_tables/je2be/0.json"],
  ]);
  expect(found.files.map(([path]) => path)).toEqual(["loot_tables/je2be/0.json"]);
  expect(found.issues.map(({pos}) => pos[0])).toEqual([2, 5, 6, 7, 10, 12]);
});

it("writes a pot's table for Bedrock with the same chances", () => {
  const all = sources({
    "p:pot": one(item("stone", {weight: 3, modifier: count({type: "uniform", min: 2, max: 5})}), {type: "empty", weight: 1}, {type: "loot_table", value: "p:nested", weight: 2}),
    "p:nested": one(item("dirt", {weight: 3}), item("sand")),
    "p:named": one(item("brick", {modifier: [count(4), {type: "set_components", components: {custom_name: "N", custom_data: {a: 1}}}]})),
    "p:swords": one(item("iron_sword", {modifier: count(2)})), "p:unmapped": one(item("unmapped")),
    "p:loop": one({type: "loot_table", value: "p:loop"}),
  });
  expect(bedrockPotTable("p:pot", all)).toEqual({lost: [], table: {pools: [{rolls: 1, entries: [
    {type: "item", name: "minecraft:stone", weight: 12, functions: [{function: "set_count", count: {min: 2, max: 5}}]},
    {type: "empty", weight: 4}, {type: "item", name: "minecraft:dirt", weight: 6}, {type: "item", name: "minecraft:sand", weight: 2},
  ]}]}});
  expect(bedrockPotTable("p:named", all)).toEqual({lost: ["minecraft:brick の minecraft:custom_data"], table: {pools: [{rolls: 1, entries: [
    {type: "item", name: "minecraft:brick", weight: 1, functions: [{function: "set_count", count: 4}, {function: "set_name", name: "N"}]},
  ]}]}});
  for (const id of ["p:swords", "p:unmapped", "p:loop"]) expect(bedrockPotTable(id, all), id).toBeTypeOf("string");
});
