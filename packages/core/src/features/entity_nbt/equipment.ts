import type { NbtPathNode } from "../../command/arguments.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";

// Internal virtual fields selected by normalization of source grammars through Java 1.21.4.
export const legacyInventory = "je2be:legacy_inventory";
/**
 * Through Java 1.21.4 the fall distance was the float `FallDistance`; 1.21.5 replaced it with the double `fall_distance`.
 * Older sources read it under this key, and the current `FallDistance` is absent as in Java (#1084).
 */
export const legacyFallDistance = "je2be:legacy_fall_distance";

export const legacyItemFields = new Map([
  ["HandItems", "je2be:legacy_hand_items"], ["ArmorItems", "je2be:legacy_armor_items"],
  ["Inventory", legacyInventory],
]);
export const legacyEquipmentSlots = new Map([
  ["je2be:legacy_hand_items", ["mainhand", "offhand"]],
  ["je2be:legacy_armor_items", ["feet", "legs", "chest", "head"]],
]);

/** Keys of Java 1.21.4 and earlier that 1.21.5 renamed or restructured, mapped to their internal virtual fields. */
export const legacyEntityFields = new Map([...legacyItemFields, ["FallDistance", legacyFallDistance]]);
const legacySelectorKeys = new Map([["Inventory", legacyInventory], ["FallDistance", legacyFallDistance]]);

/** Through Java 1.21.4 a player's Inventory also lists the armor (Slot 100-103) and offhand (-106) stacks. */
export function legacySelectorNbt(pattern: NbtCompound): NbtCompound {
  return pattern.value.has("Inventory") || pattern.value.has("FallDistance")
    ? {type: "compound", value: new Map([...pattern.value].map(([key, tag]) => [legacySelectorKeys.get(key) ?? key, tag]))} : pattern;
}

/**
 * Java types whose equipment Bedrock exposes only through commands: `hasitem` reads a slot's id and count and `replaceitem`
 * writes a component-free stack (#382). Bedrock gives none of them the equippable component; copper golems were measured in #1180.
 */
export const probedEquipmentTypes: ReadonlySet<string> = new Set([
  "minecraft:armor_stand", "minecraft:zombie", "minecraft:skeleton", "minecraft:piglin", "minecraft:villager", "minecraft:copper_golem",
]);
export const equipmentSlotNames: ReadonlySet<string> = new Set(["mainhand", "offhand", "head", "chest", "legs", "feet"]);

/** A slot probe below `equipment`: one slot, a filter of a known id and an optional positive int count, then id or count. */
export function isProbedEquipmentPath(parts: readonly NbtPathNode[]): boolean {
  const [slot, predicate, leaf] = parts;
  if (parts.length !== 3 || slot?.kind !== "key" || !equipmentSlotNames.has(slot.key)) return false;
  if (predicate?.kind !== "filter" || predicate.filter.type !== "compound" || leaf?.kind !== "key" || !["id", "count"].includes(leaf.key)) return false;
  const filter = predicate.filter.value, count = filter.get("count");
  return filter.get("id")?.type === "string" && [...filter.keys()].every(name => name === "id" || name === "count")
    && (count === undefined || count.type === "int" && count.value >= 1);
}
