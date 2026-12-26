import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeConditions, runtimeLootEntries, runtimeLootFunctions, runtimeTriggers } from "@je2be/core";
import type { Verdict } from "./compatibility-inventory.ts";

// Ledger verdicts of the loot conditions and advancement triggers the runtime evaluates (#582). The keys follow core's own
// lists, so implementing another one fails the type check until its gaps are written here.
type Condition = typeof runtimeConditions[number];
type Trigger = typeof runtimeTriggers[number] | "impossible";

const terms = "only as far as the nested terms are supported";
const conditionLoss: Record<Condition, string[]> = {
  all_of: [terms], any_of: [terms], inverted: [terms], reference: [terms],
  random_chance: ["number providers other than a constant", "Java's random sequence; only chances 0 and 1 are compared"],
  location_check: ["predicate fields other than position, dimension, block and fluid (biomes, light, structures, smokey, can_see_sky)",
    "block tags, block nbt and components, block state ranges", "fluids and fluid tags other than water and lava, fluid state"],
  int_value_check: ["values and limits other than integers and scores of this or a fixed holder (value_check until Java 26.2)"],
  time_check: ["clocks other than the overworld", "limits other than integers and scores of this or a fixed holder", "without a period, worlds whose day count differs from Java's"],
  entity_scores: ["entity targets other than this", "score limit providers other than score of this or a fixed holder", "score provider scale", "noninteger limits"],
  entity_properties: [
    "entity targets other than this",
    "entity predicate fields other than type, distance, location, flags, nbt, equipment, slots, effects, vehicle, passenger and type_specific for players (team #758, stepping_on, movement, components, predicates…)",
    "type_specific: types other than player, player fields other than gamemode, level and looking_at (stats, recipes, advancements, input…)",
    "slots: ranges other than container, hotbar, inventory, weapon, armor head to feet and player.cursor; containers of mobs",
    "nbt fields other than Tags, OnGround, NoGravity, XpLevel, PickupDelay, interaction fields, text of text_display, and stacks with id, count, custom_data, custom_model_data, damage and enchantment_glint_override (until 1.20.4 tag with custom keys, CustomModelData and display.Name)",
    "names are compared as Bedrock shows them, so different Java texts with the same look are equal",
    "equipment: item tags, body and saddle slots, components other than exact custom_data, custom_model_data, static custom_name, plain item_name and enchantment_glint_override, component predicates other than custom_data, damage.damage and the presence of custom_model_data, numbers in custom_data JSON",
    "equipment of mobs other than armor stand, zombie, skeleton, piglin and villager; on those only item IDs and their counts",
    "effects: ambient and visible, and effects Bedrock lacks (glowing, luck…)",
  ],
};
const player = "player and entity conditions only as far as predicates support them";
const item = "item fields other than items, count, exact custom_data, custom_model_data, static custom_name, plain item_name and enchantment_glint_override, partial custom_data, damage.damage and the presence of custom_model_data; item tags";
const itemData = "custom item data only on items the runtime created";
const triggerLoss: Record<Trigger, string[]> = {
  impossible: [],
  tick: [player],
  location: [player, "absolute phase of the 20-tick check"],
  using_item: [player, item, itemData, "evaluation starts on the tick after the use starts"],
  consume_item: [player, item, itemData, "items made consumable by a component; only vanilla consumables have a Bedrock completion event"],
  inventory_changed: [player, item, itemData, "equipment-only changes have no inventory event", "player conditions are sampled when the change is replayed",
    "slot counts of versions other than 26.3"],
  player_hurt_entity: [player, "damage conditions"],
  player_interacted_with_entity: [player, item, itemData, "input delivery from a normal client is not compared (#421)"],
  player_killed_entity: [player, "killing_blow fields other than source_entity and direct_entity (tags, is_direct)", "projectiles Bedrock scripts cannot spawn (fireball, small_fireball, wither_skull) are not compared"],
  entity_hurt_player: [player, "damage fields other than source_entity, type.source_entity and type.direct_entity (dealt, taken, blocked, type.tags, type.is_direct)"],
  used_totem: [player, item, itemData, "with a totem in both hands Bedrock uses the offhand one, Java the main hand one"],
  item_durability_changed: [player, item, itemData, "armor and offhand wear, and wear of the held item without an action of the player", "with delta or durability, the exact value of the use that breaks the item"],
  item_used_on_block: [player, item, itemData, "location conditions other than match_tool and the supported predicates (block_state_property…)", "in creative mode, an item used on a block that also reacts to an empty hand counts as default_block_use"],
  default_block_use: [player, "location conditions other than the supported predicates", "an empty hand: simulated players raise no event for it"],
  any_block_use: [player, item, itemData, "location conditions other than match_tool and the supported predicates", "Java's result is not recorded: Carpet players never trigger it", "clicks on signs whose commands the runtime runs"],
  recipe_crafted: [player, item, itemData, "counts of ingredients", "recipes other than shaped and shapeless crafting (smelting, smithing, stonecutting, transmute, dye…), and recipes the converter leaves out",
    "recipes whose result or ingredient shares its Bedrock item ID with another item", "two recipes with the same result whose ingredients lie in the grid together are told apart by the latest items",
    "granted on the tick after the craft"],
};

/** Scenarios the Node predicate test and the BDS scenario run compare with Java. */
const conditionTest = "packages/bridge/src/predicates.data.test.ts";
const conditionScenarios = ["predicates", "predicate-entity-state", "predicate-item-components", "predicate-player-state", "predicate-entity-fields", "predicate-location-state"];
const triggerTest = "packages/runtime-host/src/advancement-triggers.servers.test.ts";
const triggerDefinitions = "packages/bridge/src/scenario/runtime-host/advancement-triggers.ts";
const combatDefinitions = "packages/bridge/src/scenario/runtime-host/advancement-conditions.ts";
const combatTest = "packages/runtime-host/src/advancement-conditions.servers.test.ts";
const itemUseDefinitions = "packages/bridge/src/scenario/runtime-host/advancement-item-use.ts";
const itemUseTest = "packages/runtime-host/src/advancement-item-use.servers.test.ts";
const itemUseTriggers = new Set<Trigger>(["used_totem", "item_durability_changed", "item_used_on_block", "default_block_use", "any_block_use"]);
const combatTriggers = new Set<Trigger>(["player_killed_entity", "entity_hurt_player"]);
const craftDefinitions = "packages/bridge/src/scenario/runtime-host/recipe-crafted.ts";
const craftTest = "packages/runtime-host/src/recipe-crafted.servers.test.ts";
const craftClient = "poc/recipe-crafted/client.ts";
const manualTest = "packages/runtime-host/src/advancement.servers.test.ts";
const consumeTest = "packages/runtime-host/src/consume-item.servers.test.ts";

function text(root: string, file: string): string {
  if (!existsSync(join(root, file))) throw new Error(`Runtime evidence ${file} does not exist`);
  return readFileSync(join(root, file), "utf8");
}

/** Loot condition IDs used by a scenario's predicates. A bare string is a reference. */
export function conditionsIn(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === "string") found.add("minecraft:reference");
  else if (Array.isArray(value)) for (const term of value) conditionsIn(term, found);
  else if (value && typeof value === "object") {
    const { type, condition, terms, term } = value as Record<string, unknown>;
    const id = condition ?? type;
    if (typeof id === "string") found.add(id.includes(":") ? id : `minecraft:${id}`);
    for (const nested of [terms, term]) if (nested !== undefined) conditionsIn(nested, found);
  }
  return found;
}

export function conditionVerdicts(root: string, java: string): Map<string, Verdict> {
  const test = text(root, conditionTest);
  const sources = new Map<string, string[]>();
  for (const scenario of conditionScenarios) {
    if (!test.includes(`"datapack/${scenario}"`)) throw new Error(`${conditionTest} does not name datapack/${scenario}`);
    const file = `scenarios/datapack/${scenario}.json`;
    const { datapack } = JSON.parse(text(root, file)) as { datapack: { predicates: Record<string, unknown> } };
    for (const id of conditionsIn(Object.values(datapack.predicates))) sources.set(id, [...(sources.get(id) ?? []), file]);
  }
  return new Map(runtimeConditions.map(name => {
    const id = `minecraft:${name}`, files = sources.get(id);
    if (!files) throw new Error(`No runtime scenario covers loot condition ${id}`);
    return [id, {
      method: "runtime", implementation: "partial", loss: conditionLoss[name], issue: name === "entity_scores" ? 582 : ["int_value_check", "time_check"].includes(name) ? 914 : 414,
      evidence: { confidence: "measured", source: [...files, conditionTest].join("; "),
        scope: `Java ${java}: predicate files referenced by execute if/unless predicate and predicate= match Java's recorded results; values outside the scenarios unverified` },
    }];
  }));
}

export function triggerVerdicts(root: string, java: string, bedrock: string): Map<string, Verdict> {
  const basic = text(root, triggerDefinitions), combat = text(root, combatDefinitions), itemUse = text(root, itemUseDefinitions);
  for (const file of [craftDefinitions, craftTest, craftClient, triggerTest, consumeTest, combatTest, itemUseTest]) text(root, file);
  if (!text(root, manualTest).includes("minecraft:impossible")) throw new Error(`${manualTest} no longer uses minecraft:impossible`);
  return new Map((["impossible", ...runtimeTriggers] as Trigger[]).map((name): [string, Verdict] => {
    if (name === "recipe_crafted") return [`minecraft:${name}`, {
      method: "runtime", implementation: "partial", loss: triggerLoss[name], issue: 1633,
      evidence: { confidence: "measured", source: `${craftDefinitions}; ${craftTest}; ${craftClient}`,
        scope: `Java ${java} / BDS ${bedrock}: criteria and reward functions match Java's recorded results for a protocol client's crafts; a normal client is not compared` },
    }];
    const definitions = itemUseTriggers.has(name) ? itemUse : combatTriggers.has(name) ? combat : basic;
    if (name !== "impossible" && !definitions.includes(`["${name}", `)) throw new Error(`No runtime scenario covers advancement trigger ${name}`);
    if (itemUseTriggers.has(name)) {
      const recorded = name !== "any_block_use";
      return [`minecraft:${name}`, {
        method: "runtime", implementation: "partial", loss: triggerLoss[name], issue: 897,
        evidence: { confidence: recorded ? "measured" : "estimated", source: `${itemUseDefinitions}; ${itemUseTest}`,
          scope: `Java ${java} / BDS ${bedrock}: ` + (recorded ? "criteria and reward functions match Java's recorded results; inputs outside the test unverified"
            : "met on Bedrock whenever item_used_on_block or default_block_use is; Java's own result is not recorded") },
      }];
    }
    return [`minecraft:${name}`, {
      method: "runtime", implementation: "partial", loss: triggerLoss[name].length ? triggerLoss[name] : null, issue: name === "impossible" ? 412 : combatTriggers.has(name) ? 667 : 413,
      evidence: { confidence: "measured", source: name === "impossible" ? manualTest : [...(combatTriggers.has(name) ? [] : [triggerDefinitions, triggerTest]), ...(name === "consume_item" ? [consumeTest] : []),
          ...(combat.includes(`["${name}", `) ? [combatDefinitions, combatTest] : [])].join("; "),
        scope: `Java ${java} / BDS ${bedrock}: ` + (name === "impossible" ? "never granted naturally; manual grant and revoke match Java" : "criteria and reward functions match Java's recorded results; inputs outside the test unverified") },
    }];
  }));
}

type LootEntryName = typeof runtimeLootEntries[number];
type LootFunctionName = typeof runtimeLootFunctions[number];
const itemValues = "values Bedrock items cannot hold are left out with a warning, as for give";
const entryLoss: Record<LootEntryName, string[]> = {
  item: ["items without one Bedrock item fail the command"], empty: [], group: [], alternatives: [], sequence: [],
  loot_table: ["vanilla tables are not shipped; naming one fails the command"],
};
const functionLoss: Record<LootFunctionName, string[]> = {
  set_count: ["number providers other than constant, uniform and binomial"],
  set_components: [itemValues, "removing components the item has by default"],
  set_custom_data: [],
  set_name: [itemValues], set_lore: [itemValues],
  set_nbt: [itemValues, "unmapped vanilla keys are left out with a warning"],
  set_written_book_pages: [itemValues, "long pages may be split to fit Bedrock"],
  set_enchantments: ["Java enchantments outside Bedrock's item, level and combination limits are approximated with a warning"],
  set_damage: ["only constant and uniform providers; uses Bedrock maximum durability"],
  set_custom_model_data: ["comparison data only; resource-pack appearance is not transferred"],
  apply_bonus: [], explosion_decay: [], enchanted_count_increase: [],
};
const lootSource = "only the loot source of /loot; blocks, mobs, fishing and chests keep Bedrock's own tables";
const lootScenario = "scenarios/datapack/loot.json", lootTest = "packages/bridge/src/scenario/scenarios.servers.test.ts";

/** Ledger verdicts of the loot entries and functions `loot … loot` evaluates (#894). */
export function lootVerdicts(root: string, java: string, bedrock: string): {entries: Map<string, Verdict>; functions: Map<string, Verdict>} {
  const scenario = text(root, lootScenario);
  text(root, lootTest);
  const verdict = (name: string, loss: string[]): [string, Verdict] => {
    // set_nbt left the game with 1.20.5, so the scenario, recorded on the fixed version, cannot hold it.
    if (name !== "set_nbt" && !scenario.includes(`"minecraft:${name}"`)) throw new Error(`${lootScenario} does not use ${name}`);
    return [`minecraft:${name}`, {
      method: "runtime", implementation: "partial", loss: [...loss, lootSource], issue: ["set_written_book_pages", "set_enchantments", "set_damage", "set_custom_model_data", "apply_bonus", "explosion_decay", "enchanted_count_increase"].includes(name) ? 1012 : 894,
      evidence: { confidence: "measured", source: `${lootScenario}; ${lootTest}`,
        scope: `Java ${java} / BDS ${bedrock}: loot give, insert, spawn and replace match Java's recorded results; values outside the scenario unverified` },
    }];
  };
  return {
    entries: new Map(runtimeLootEntries.map(name => verdict(name, entryLoss[name]))),
    functions: new Map(runtimeLootFunctions.filter(name => name !== "set_nbt").map(name => verdict(name, functionLoss[name]))),
  };
}
