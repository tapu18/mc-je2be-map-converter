import type { ScenarioDatapack } from "../types.ts";
import type { CraftTrial } from "./recipe-crafted.ts";

// Recipes whose result has components (#1640). The tick function counts what each player holds, through item predicates.

const mark = (value: number) => ({"minecraft:custom_data": {mark: value}});
const item = (id: string) => `minecraft:${id}`;
const loose = (ingredients: string[], id: string, count = 1, components?: object) =>
  ({type: "minecraft:crafting_shapeless", ingredients: ingredients.map(item), result: {id: item(id), count, ...(components && {components})}});
export const resultCounts: Record<string, string> = {
  marked: "*[custom_data~{mark:1b}]", stacked: "*[custom_data~{mark:2b}]",
  shovels: "golden_shovel", emeralds: "emerald", swords: "iron_sword",
};
export const resultNames = [...Object.keys(resultCounts), "crafted"];
export const resultDatapack: ScenarioDatapack = {
  functions: {
    "probe:tick": ["execute as @a run function probe:count"],
    "probe:count": Object.entries(resultCounts).map(([name, predicate]) => `execute store result score @s ${name} run clear @s ${predicate} 0`),
    "probe:crafted": ["scoreboard players add @s crafted 1", "advancement revoke @s only probe:crafted"],
  },
  functionTags: {"minecraft:tick": {values: ["probe:tick"]}},
  advancements: {"probe:crafted": {criteria: Object.fromEntries(["probe:tool", "probe:stack", "demo:iron_sword"].map(id => [id, {trigger: "minecraft:recipe_crafted", conditions: {recipes: id}}])),
    requirements: [["probe:tool", "probe:stack", "demo:iron_sword"]], rewards: {function: "probe:crafted"}}},
  recipes: {
    "probe:tool": loose(["amethyst_shard", "flint"], "golden_shovel", 1, {...mark(1), "minecraft:custom_name": "Probe"}),
    // The same item without components, from a grid that also holds the ingredients of the one above.
    "probe:plain": loose(["amethyst_shard", "flint", "feather"], "golden_shovel"),
    "probe:stack": loose(["flint", "brick", "brick"], "emerald", 2, mark(2)),
    // The grid and the item of the vanilla recipe. Java 26.3 takes this one, whose ID sorts first.
    "demo:iron_sword": {type: "minecraft:crafting_shaped", pattern: ["I", "I", "S"], key: {I: item("iron_ingot"), S: item("stick")}, result: {id: item("iron_sword"), components: mark(1)}},
  },
};

type Trial = Omit<CraftTrial, "instead"> & {recipe: string; made: [id: string, count: number]};
const tool: Pick<Trial, "items" | "recipe" | "made"> = {items: [["amethyst_shard", 2], ["flint", 2]], recipe: "probe:tool", made: ["golden_shovel", 1]};
const stack: Pick<Trial, "recipe" | "made"> = {recipe: "probe:stack", made: ["emerald", 2]};
export const resultTrials: Record<string, Trial> = {
  table: {...tool, screen: "table", lay: [[0, 0, 1], [1, 1, 1]], take: 1},
  hand: {...tool, screen: "hand", lay: [[0, 0, 1], [1, 1, 1]], take: 1},
  throw: {...tool, screen: "table", lay: [[0, 0, 1], [1, 1, 1]], take: "throw"},
  shift: {...stack, items: [["flint", 2], ["brick", 4]], screen: "table", lay: [[0, 0, 2], [1, 1, 2], [1, 2, 2]], take: "shift"},
  beside_plain: {...stack, items: [["flint", 1], ["brick", 2], ["emerald", 3]], screen: "table", lay: [[0, 0, 1], [1, 1, 1], [1, 2, 1]], take: "shift"},
  vanilla_grid: {items: [["iron_ingot", 2], ["stick", 1]], recipe: "demo:iron_sword", made: ["iron_sword", 1], screen: "table", lay: [[0, 0, 1], [0, 3, 1], [1, 6, 1]], take: 1},
  plain: {items: [["amethyst_shard", 1], ["flint", 1], ["feather", 1]], recipe: "probe:plain", made: ["golden_shovel", 1], screen: "table", lay: [[0, 0, 1], [1, 1, 1], [2, 2, 1]], take: 1},
  laid_back: {...tool, screen: "table", lay: [[0, 0, 1], [1, 1, 1]]},
};
