import type { ScenarioDatapack } from "../types.ts";

// recipe_crafted of advancements (#1633). Each reward counts the achievement and revokes it, so every craft is counted.

const stick = "minecraft:stick", oak = {items: "minecraft:oak_planks"}, birch = {items: "minecraft:birch_planks"};
const definitions: Record<string, object> = {
  stick: {recipes: stick},
  stick_oak: {recipes: stick, ingredients: [oak]},
  stick_oak_oak: {recipes: stick, ingredients: [oak, oak]},
  stick_oak_birch: {recipes: stick, ingredients: [oak, birch]},
  stick_three: {recipes: stick, ingredients: [oak, oak, oak]},
  stick_two_of: {recipes: stick, ingredients: [{...oak, count: {min: 2}}]},
  table: {recipes: "minecraft:crafting_table"},
  shaped: {recipes: "probe:shaped"},
  shapeless: {recipes: "probe:shapeless"},
  shapeless_flint: {recipes: "probe:shapeless", ingredients: [{items: "minecraft:flint"}]},
  smelted: {recipes: "minecraft:stone"},
  either: {recipes: ["probe:shaped", "probe:shapeless"]},
};
export const craftNames = [...Object.keys(definitions), "crafter"];
export const craftDatapack: ScenarioDatapack = {functions: {}, advancements: {}, recipes: {
  "probe:shaped": {type: "minecraft:crafting_shaped", pattern: ["AB"], key: {A: "minecraft:amethyst_shard", B: "minecraft:flint"}, result: {id: "minecraft:golden_shovel"}},
  "probe:shapeless": {type: "minecraft:crafting_shapeless", ingredients: ["minecraft:flint", "minecraft:brick", "minecraft:brick"], result: {id: "minecraft:emerald", count: 2}},
}};
for (const name of craftNames) {
  const [trigger, conditions] = name === "crafter" ? ["crafter_recipe_crafted", {recipes: stick}] : ["recipe_crafted", definitions[name]!];
  craftDatapack.advancements![`probe:${name}`] = {criteria: {test: {trigger: `minecraft:${trigger}`, conditions}}, rewards: {function: `probe:reward_${name}`}};
  craftDatapack.functions[`probe:reward_${name}`] = [`scoreboard players add @s ${name} 1`, `advancement revoke @s only probe:${name}`];
}

/**
 * `items` go to the hotbar from its first slot. `lay` puts `count` of a hotbar slot into cells of the grid, counted from the
 * top left in rows of 3 (table) or 2 (hand). `take` clicks the result as often as given, shift-clicks it once, or throws it out of the screen.
 */
export interface CraftTrial {
  items: [id: string, count: number][];
  screen: "table" | "hand";
  lay: [slot: number, cell: number, count: number][];
  take?: number | "shift" | "throw";
  /** What happens instead of a craft: the items come from elsewhere. */
  instead?: "give" | "pickup" | "crafter" | "furnace";
}
const planks: CraftTrial["items"] = [["oak_planks", 4]];
export const craftTrials: Record<string, CraftTrial> = {
  table_click: {items: planks, screen: "table", lay: [[0, 0, 1], [0, 3, 1]], take: 1},
  table_click_twice: {items: planks, screen: "table", lay: [[0, 0, 2], [0, 3, 2]], take: 2},
  table_shift: {items: planks, screen: "table", lay: [[0, 0, 2], [0, 3, 2]], take: "shift"},
  table_mixed: {items: [["oak_planks", 1], ["birch_planks", 1]], screen: "table", lay: [[0, 1, 1], [1, 4, 1]], take: 1},
  hand_click: {items: planks, screen: "hand", lay: [[0, 0, 1], [0, 2, 1]], take: 1},
  hand_shift: {items: planks, screen: "hand", lay: [[0, 0, 2], [0, 2, 2]], take: "shift"},
  hand_table: {items: planks, screen: "hand", lay: [[0, 0, 1], [0, 1, 1], [0, 2, 1], [0, 3, 1]], take: 1},
  pack_shaped: {items: [["amethyst_shard", 1], ["flint", 1]], screen: "hand", lay: [[0, 0, 1], [1, 1, 1]], take: 1},
  pack_shapeless: {items: [["flint", 1], ["brick", 2]], screen: "table", lay: [[1, 0, 1], [0, 1, 1], [1, 2, 1]], take: "shift"},
  throw_result: {items: planks, screen: "table", lay: [[0, 0, 1], [0, 3, 1]], take: "throw"},
  laid_back: {items: planks, screen: "table", lay: [[0, 0, 1], [0, 3, 1]]},
  give: {items: planks, screen: "hand", lay: [], instead: "give"},
  pickup: {items: planks, screen: "hand", lay: [], instead: "pickup"},
  crafter: {items: planks, screen: "hand", lay: [], instead: "crafter"},
  furnace: {items: [], screen: "hand", lay: [], instead: "furnace"},
};

/** What each trial makes: the recipe, the item, and how many of it one craft gives. */
export const craftResult = (trial: string): [recipe: string, item: string, count: number] => results[trial] ?? ["minecraft:stick", "stick", 4];
const results: Record<string, [string, string, number]> = {
  hand_table: ["minecraft:crafting_table", "crafting_table", 1], pack_shaped: ["probe:shaped", "golden_shovel", 1], pack_shapeless: ["probe:shapeless", "emerald", 2],
};

/** Bedrock shows neither how many items lie in a cell nor who is near a crafter, and a furnace is no crafting grid. */
export const undetectedCrafts = ["stick_two_of", "smelted", "crafter"];
