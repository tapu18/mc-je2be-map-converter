import type { ScenarioDatapack } from "../types.ts";

// Totem, durability and block use triggers of advancements (#897). Every definition is checked against every trial.

const tool = (predicate: object) => ({type: "minecraft:match_tool", predicate});
const block = (blocks: string) => ({type: "minecraft:location_check", predicate: {block: {blocks}}});
const model1 = {components: {"minecraft:custom_model_data": {strings: ["1"]}}};
const key1 = {predicates: {"minecraft:custom_data": {id: "key1"}}};
const definitions: Record<string, [string, object]> = {
  totem_any: ["used_totem", {}],
  totem_model: ["used_totem", {item: {items: "minecraft:totem_of_undying", ...model1}}],
  wear_any: ["item_durability_changed", {}],
  wear_data: ["item_durability_changed", {item: {items: ["minecraft:iron_sword"], ...key1}}],
  wear_new: ["item_durability_changed", {item: {predicates: {"minecraft:damage": {damage: 0}}}}],
  wear_left: ["item_durability_changed", {durability: {max: 100}}],
  wear_left_249: ["item_durability_changed", {durability: 249}],
  wear_delta: ["item_durability_changed", {delta: -1}],
  used_any: ["item_used_on_block", {}],
  used_egg: ["item_used_on_block", {location: tool({items: "minecraft:cow_spawn_egg"})}],
  used_farmland: ["item_used_on_block", {location: block("minecraft:farmland")}],
  used_dirt_on_stone: ["item_used_on_block", {location: {type: "minecraft:all_of", terms: [tool({items: "minecraft:dirt"}), block("minecraft:stone")]}}],
  default_any: ["default_block_use", {}],
  default_chest: ["default_block_use", {location: block("minecraft:ender_chest")}],
  block_any: ["any_block_use", {}],
  block_chest: ["any_block_use", {location: block("minecraft:ender_chest")}],
  block_dirt: ["any_block_use", {location: tool({items: "minecraft:dirt"})}],
};
export const itemUseNames = Object.keys(definitions);
/**
 * Java triggers any_block_use where the server receives the client's input. Carpet's player enters below that and never
 * does, so the test derives the expected results from the other two block triggers.
 */
export const anyBlockUseNames = itemUseNames.filter(name => definitions[name]![0] === "any_block_use");
export const itemUseDatapack: ScenarioDatapack = {functions: {}, advancements: {}};
for (const [name, [trigger, conditions]] of Object.entries(definitions)) {
  itemUseDatapack.advancements![`probe:${name}`] = {
    criteria: {test: {trigger: `minecraft:${trigger}`, conditions}}, rewards: {function: `probe:reward_${name}`},
  };
  itemUseDatapack.functions[`probe:reward_${name}`] = [`scoreboard players add @s ${name} 1`];
}

/** `last` leaves one point of durability: Bedrock gives some tools another maximum than Java. */
type Stack = {item: string; count?: number; damage?: number; last?: boolean; components?: string};
/**
 * `main` and `off` are held, `block` is placed in front of the player and `action` is the input. `replace` puts
 * another stack in the main hand with a command, `draw` draws and releases a bow, and `cast` casts a fishing rod and
 * reels it in. `sneak` holds the sneak key through the input.
 */
export type ItemUseTrial = {main?: Stack; off?: Stack; block?: string; sneak?: boolean; action: "die" | "attack" | "mine" | "use" | "draw" | "cast" | {replace: Stack}};
const data = '{"minecraft:custom_data":{id:"key1"}}', model = '{"minecraft:custom_model_data":{strings:["1"]}}';
export const itemUseTrials: Record<string, ItemUseTrial> = {
  totem_off: {off: {item: "totem_of_undying"}, action: "die"},
  totem_off_model: {off: {item: "totem_of_undying", components: model}, action: "die"},
  totem_main_model: {main: {item: "totem_of_undying", components: model}, action: "die"},
  totem_both: {main: {item: "totem_of_undying"}, off: {item: "totem_of_undying", components: model}, action: "die"},
  attack: {main: {item: "iron_sword"}, action: "attack"},
  attack_data: {main: {item: "iron_sword", components: data}, action: "attack"},
  attack_worn: {main: {item: "iron_sword", damage: 200}, action: "attack"},
  attack_stick: {main: {item: "stick"}, action: "attack"},
  attack_break: {main: {item: "iron_sword", damage: 249, last: true}, action: "attack"},
  bow: {main: {item: "bow"}, off: {item: "arrow", count: 8}, action: "draw"},
  rod: {main: {item: "fishing_rod"}, block: "stone", action: "cast"},
  mine: {main: {item: "iron_pickaxe"}, block: "stone", action: "mine"},
  replace_worn: {main: {item: "iron_sword"}, action: {replace: {item: "iron_sword", damage: 5}}},
  hoe: {main: {item: "iron_hoe"}, block: "dirt", action: "use"},
  flint: {main: {item: "flint_and_steel"}, block: "stone", action: "use"},
  egg: {main: {item: "cow_spawn_egg"}, block: "stone", action: "use"},
  place: {main: {item: "dirt", count: 2}, block: "stone", action: "use"},
  place_last: {main: {item: "dirt"}, block: "stone", action: "use"},
  chest_dirt: {main: {item: "dirt", count: 2}, block: "ender_chest", action: "use"},
  table_stick: {main: {item: "stick"}, block: "crafting_table", action: "use"},
  stone_stick: {main: {item: "stick"}, block: "stone", action: "use"},
  sneak_dirt_table: {main: {item: "dirt", count: 2}, block: "crafting_table", sneak: true, action: "use"},
  sneak_dirt_chest: {main: {item: "dirt", count: 2}, block: "ender_chest", sneak: true, action: "use"},
};

/** Trials whose result differs from Java on Bedrock, with the reason. */
export const itemUseDiffs: Record<string, {reason: string; met: string[]}> = {
  totem_both: {reason: "Java uses the totem in the main hand first, Bedrock the one in the offhand", met: ["totem_any", "totem_model"]},
  rod: {reason: "A fishing rod lasts 64 uses in Java and 384 in Bedrock, so more than 100 are left", met: ["wear_any", "wear_new"]},
};
