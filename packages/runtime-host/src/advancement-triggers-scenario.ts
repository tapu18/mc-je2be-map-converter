import type { ScenarioDatapack } from "../../bridge/src/scenario/types.ts";

export const triggerNames = ["tick", "inventory", "multi", "location", "using", "consume", "hurt", "interact"];
export const knownDiffs = {
  inventory: "BDS replays payloads in the next writable callback; slot images preserve same-tick intermediate writes, but player location is read at replay time.",
  location: "Both editions check every 20 ticks; BDS starts the phase per online player. Absolute phase is not compared (#411).",
  using: "BDS starts evaluating on the tick after itemStartUse; both use a held apple in this scenario. Bow input requires the normal client check in #421.",
  interact: "Carpet bypasses Java advancement listeners and GameTest omits the target event (#411). Java explicitly grants after the same target/item guard; BDS injects the target payload through dispatchAdvancement. Normal client delivery is tracked in #421.",
};
export const triggerDatapack: ScenarioDatapack = {functions: {}, advancements: {}};
const entity = (predicate: object) => ({type: "minecraft:entity_properties", entity: "this", predicate});
const definitions: Record<string, [string, object]> = {
  tick: ["tick", {}],
  inventory: ["inventory_changed", {items: [{items: "minecraft:diamond", count: {min: 2}}]}],
  multi: ["inventory_changed", {items: [{items: "minecraft:diamond", count: {min: 2}}, {items: "minecraft:emerald"}], slots: {occupied: 2, empty: 41}}],
  location: ["location", {player: entity({"minecraft:location": {dimension: "minecraft:overworld", position: {x: {min: 12, max: 13}, y: {min: 79, max: 81}}}})}],
  using: ["using_item", {item: {items: "minecraft:apple", count: {min: 2}}}],
  consume: ["consume_item", {item: {items: "minecraft:apple", count: {min: 2}}}],
  hurt: ["player_hurt_entity", {entity: entity({"minecraft:entity_type": "minecraft:cow"})}],
  interact: ["player_interacted_with_entity", {item: {items: "minecraft:emerald", count: {min: 2}}, entity: entity({"minecraft:entity_type": "minecraft:cow"})}],
};
for (const [name, [trigger, conditions]] of Object.entries(definitions)) {
  triggerDatapack.advancements![`probe:${name}`] = {
    criteria: {test: {trigger: `minecraft:${trigger}`, conditions}}, rewards: {function: `probe:reward_${name}`},
  };
  triggerDatapack.functions[`probe:reward_${name}`] = [`scoreboard players add @s ${name} 1`];
}
