import type { ScenarioDatapack } from "../types.ts";

// Combat triggers and item conditions of advancements (#667). Every definition is checked against every trial.

const tagged = (tag: string) => ({"minecraft:nbt": `{Tags:["${tag}"]}`});
const entity = (predicate: object) => ({type: "minecraft:entity_properties", entity: "this", predicate});
const held = (item: object) => ({items: [item]});
const key1 = {predicates: {"minecraft:custom_data": {id: "key1"}}};
const model1 = {components: {"minecraft:custom_model_data": {strings: ["1"]}}};
const definitions: Record<string, [string, object]> = {
  killed_any: ["player_killed_entity", {}],
  killed_tag: ["player_killed_entity", {entity: entity(tagged("target"))}],
  killed_type: ["player_killed_entity", {entity: entity({"minecraft:entity_type": "minecraft:cow"})}],
  killed_arrow: ["player_killed_entity", {killing_blow: {direct_entity: {"minecraft:entity_type": "minecraft:arrow"}}}],
  killed_source: ["player_killed_entity", {killing_blow: {source_entity: {"minecraft:entity_type": "minecraft:player"}}}],
  hurt_any: ["entity_hurt_player", {}],
  hurt_tag: ["entity_hurt_player", {damage: {source_entity: tagged("target")}}],
  hurt_gear: ["entity_hurt_player", {damage: {source_entity: {"minecraft:equipment": {mainhand: {items: "minecraft:stone"}}}}}],
  hurt_arrow: ["entity_hurt_player", {damage: {type: {direct_entity: {"minecraft:entity_type": "minecraft:arrow"}}}}],
  data_snbt: ["inventory_changed", held({predicates: {"minecraft:custom_data": '{Tags:["a"]}'}})],
  data_json: ["inventory_changed", held(key1)],
  data_exact: ["inventory_changed", held({components: {"minecraft:custom_data": {id: "key1"}}})],
  data_pair: ["inventory_changed", {items: [key1, {items: "minecraft:nether_star"}]}],
  model: ["inventory_changed", held(model1)],
  model_present: ["inventory_changed", held({predicates: {"minecraft:custom_model_data": {strings: ["1"]}}})],
  name: ["inventory_changed", held({components: {"minecraft:item_name": "Curry"}})],
  name_object: ["inventory_changed", held({components: {"minecraft:item_name": {text: "Curry"}}})],
  glint_on: ["inventory_changed", held({components: {"minecraft:enchantment_glint_override": true}})],
  glint_off: ["inventory_changed", held({components: {"minecraft:enchantment_glint_override": false}})],
  used_data: ["using_item", {item: key1}],
  used_model: ["using_item", {item: model1}],
  consumed_data: ["consume_item", {item: {items: "minecraft:potion", ...key1}}],
  consumed_model: ["consume_item", {item: {items: "minecraft:potion", ...model1}}],
};
export const conditionNames = Object.keys(definitions);
export const conditionDatapack: ScenarioDatapack = {functions: {}, advancements: {}};
for (const [name, [trigger, conditions]] of Object.entries(definitions)) {
  conditionDatapack.advancements![`probe:${name}`] = {
    criteria: {test: {trigger: `minecraft:${trigger}`, conditions}}, rewards: {function: `probe:reward_${name}`},
  };
  conditionDatapack.functions[`probe:reward_${name}`] = [`scoreboard players add @s ${name} 1`];
}

/** Stacks put into the inventory, next to an earlier `beside`. BDS gets the same components through the runtime's virtual store. */
export const itemTrials: Record<string, {item: string; components?: string; beside?: string}> = {
  plain: {item: "diamond_sword"},
  key1: {item: "diamond_sword", components: '{"minecraft:custom_data":{id:"key1"}}'},
  key1_pair: {item: "diamond_sword", components: '{"minecraft:custom_data":{id:"key1"}}', beside: "nether_star"},
  key1_more: {item: "diamond_sword", components: '{"minecraft:custom_data":{id:"key1",n:1}}'},
  key2: {item: "diamond_sword", components: '{"minecraft:custom_data":{id:"key2"}}'},
  tags: {item: "diamond_sword", components: '{"minecraft:custom_data":{Tags:["b","a"]}}'},
  model1: {item: "diamond_sword", components: '{"minecraft:custom_model_data":{strings:["1"]}}'},
  model2: {item: "diamond_sword", components: '{"minecraft:custom_model_data":{strings:["2"]}}'},
  named: {item: "diamond_sword", components: '{"minecraft:item_name":"Curry"}'},
  named_object: {item: "diamond_sword", components: '{"minecraft:item_name":{text:"Curry"}}'},
  named_styled: {item: "diamond_sword", components: '{"minecraft:item_name":{text:"Curry",color:"red"}}'},
  glint_on: {item: "diamond_sword", components: '{"minecraft:enchantment_glint_override":1b}'},
  glint_off: {item: "diamond_sword", components: '{"minecraft:enchantment_glint_override":0b}'},
  // Glints by default.
  star: {item: "nether_star"},
};
export const drinkTrials: typeof itemTrials = {
  water: {item: "potion"},
  drink_key1: {item: "potion", components: '{"minecraft:custom_data":{id:"key1"}}'},
  drink_model1: {item: "potion", components: '{"minecraft:custom_model_data":{strings:["1"]}}'},
};
/** One bracketed item argument from the SNBT above. */
export function itemArgument({item, components}: {item: string; components?: string}): string {
  return item + (components ? "[" + components.slice(1, -1).replace(/^"([^"]+)":/, "$1=") + "]" : "");
}

/**
 * Combat steps. `victim` is damaged by the causing entity `by`, directly or with its projectile. Amount "kill" is /kill.
 * Each trial has new mobs: a cow (tag target), a pig and a skeleton (tag target, holding stone). Java applies projectile
 * damage with /damage; BDS shoots the projectile.
 */
export type CombatStep = {wait: number} | {victim: "cow" | "pig" | "player"; amount: number | "kill"; by?: "player" | "mob"; projectile?: "arrow" | "snowball"};
export const combatTrials: Record<string, CombatStep[]> = {
  kill_cow: [{victim: "cow", amount: 100, by: "player"}],
  kill_pig: [{victim: "pig", amount: 100, by: "player"}],
  kill_arrow: [{victim: "cow", amount: 100, by: "player", projectile: "arrow"}],
  kill_without_player: [{victim: "cow", amount: 100}],
  kill_by_mob: [{victim: "cow", amount: 100, by: "mob"}],
  kill_command: [{victim: "cow", amount: "kill"}],
  // The player keeps the credit for a while after a hit.
  credit: [{victim: "cow", amount: 1, by: "player"}, {wait: 60}, {victim: "cow", amount: 100}],
  credit_mob: [{victim: "cow", amount: 1, by: "player"}, {wait: 60}, {victim: "cow", amount: 100, by: "mob"}],
  credit_command: [{victim: "cow", amount: 1, by: "player"}, {wait: 60}, {victim: "cow", amount: "kill"}],
  credit_late: [{victim: "cow", amount: 1, by: "player"}, {wait: 95}, {victim: "cow", amount: 100}],
  credit_expired: [{victim: "cow", amount: 1, by: "player"}, {wait: 105}, {victim: "cow", amount: 100}],
  // A snowball deals no damage to a cow but still gives the credit.
  credit_snowball: [{victim: "cow", amount: 0, by: "player", projectile: "snowball"}, {wait: 20}, {victim: "cow", amount: 100}],
  hurt_fall: [{victim: "player", amount: 1}],
  hurt_mob: [{victim: "player", amount: 1, by: "mob"}],
  hurt_arrow: [{victim: "player", amount: 1, by: "mob", projectile: "arrow"}],
};
