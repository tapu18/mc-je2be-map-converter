import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeConditions, runtimeTriggers } from "@je2be/core";
import type { Verdict } from "./compatibility-inventory.ts";

// Ledger verdicts of the loot conditions and advancement triggers the runtime evaluates (#582). The keys follow core's own
// lists, so implementing another one fails the type check until its gaps are written here.
type Condition = typeof runtimeConditions[number];
type Trigger = typeof runtimeTriggers[number] | "impossible";

const lootTables = "loot tables do not evaluate conditions yet (#894)";
const terms = "only as far as the nested terms are supported";
const conditionLoss: Record<Condition, string[]> = {
  all_of: [terms], any_of: [terms], inverted: [terms], reference: [terms],
  random_chance: ["number providers other than a constant", "Java's random sequence; only chances 0 and 1 are compared"],
  location_check: ["predicate fields other than position, dimension and block (biomes, fluid, light, structures, smokey, can_see_sky)",
    "block tags, block nbt and components, block state ranges", "noninteger offsets"],
  entity_scores: ["entity targets other than this", "score limit providers other than score of this or a fixed holder", "score provider scale", "noninteger limits"],
  entity_properties: [
    "entity targets other than this",
    "entity predicate fields other than type, distance, location, flags, nbt, equipment and effects (type_specific, team, vehicle, passenger, slots, stepping_on, movement, components, predicates…)",
    "entity type tags",
    "nbt fields other than Tags, OnGround, NoGravity, interaction fields and Item/SelectedItem id, count and custom_data",
    "equipment: item tags, body and saddle slots, components other than exact custom_data and custom_model_data, component predicates other than custom_data and damage.damage, numbers in custom_data JSON",
    "equipment of mobs other than armor stand, zombie, skeleton, piglin and villager; on those only item IDs and their counts",
    "effects: ambient and visible, and effects Bedrock lacks (glowing, luck…)",
  ],
};
const player = "player and entity conditions only as far as predicates support them";
const item = "item fields other than items and count (components, predicates), item tags";
const triggerLoss: Record<Trigger, string[]> = {
  impossible: [],
  tick: [player],
  location: [player, "absolute phase of the 20-tick check"],
  using_item: [player, item, "evaluation starts on the tick after the use starts"],
  consume_item: [player, item, "items made consumable by a component; only vanilla consumables have a Bedrock completion event"],
  inventory_changed: [player, item, "equipment-only changes have no inventory event", "player conditions are sampled when the change is replayed",
    "slot counts of versions other than 26.3"],
  player_hurt_entity: [player, "damage conditions"],
  player_interacted_with_entity: [player, item, "input delivery from a normal client is not compared (#421)"],
};

/** Scenarios the Node predicate test and the BDS scenario run compare with Java. */
const conditionTest = "packages/bridge/src/predicates.data.test.ts";
const conditionScenarios = ["predicates", "predicate-entity-state", "predicate-item-components"];
const triggerTest = "packages/runtime-host/src/advancement-triggers.servers.test.ts";
const triggerDefinitions = "packages/bridge/src/scenario/runtime-host/advancement-triggers.ts";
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
      method: "runtime", implementation: "partial", loss: [...conditionLoss[name], lootTables], issue: name === "entity_scores" ? 582 : 414,
      evidence: { confidence: "measured", source: [...files, conditionTest].join("; "),
        scope: `Java ${java}: predicate files referenced by execute if/unless predicate and predicate= match Java's recorded results; values outside the scenarios unverified` },
    }];
  }));
}

export function triggerVerdicts(root: string, java: string, bedrock: string): Map<string, Verdict> {
  const definitions = text(root, triggerDefinitions);
  for (const file of [triggerTest, consumeTest]) text(root, file);
  if (!text(root, manualTest).includes("minecraft:impossible")) throw new Error(`${manualTest} no longer uses minecraft:impossible`);
  return new Map((["impossible", ...runtimeTriggers] as Trigger[]).map(name => {
    if (name !== "impossible" && !definitions.includes(`["${name}", `)) throw new Error(`No runtime scenario covers advancement trigger ${name}`);
    return [`minecraft:${name}`, {
      method: "runtime", implementation: "partial", loss: triggerLoss[name].length ? triggerLoss[name] : null, issue: name === "impossible" ? 412 : 413,
      evidence: { confidence: "measured", source: name === "impossible" ? manualTest : [triggerDefinitions, triggerTest, ...(name === "consume_item" ? [consumeTest] : [])].join("; "),
        scope: `Java ${java} / BDS ${bedrock}: ` + (name === "impossible" ? "never granted naturally; manual grant and revoke match Java" : "criteria and reward functions match Java's recorded results; inputs outside the test unverified") },
    }];
  }));
}
