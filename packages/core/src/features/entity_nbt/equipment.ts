import type { NbtCompound } from "../../nbt/nbt.ts";

// Internal virtual fields selected by normalization of source grammars through Java 1.21.4.
export const legacyInventory = "je2be:legacy_inventory";
export const legacyItemFields = new Map([
  ["HandItems", "je2be:legacy_hand_items"], ["ArmorItems", "je2be:legacy_armor_items"],
  ["Inventory", legacyInventory],
]);
export const legacyEquipmentSlots = new Map([
  ["je2be:legacy_hand_items", ["mainhand", "offhand"]],
  ["je2be:legacy_armor_items", ["feet", "legs", "chest", "head"]],
]);

/** Through Java 1.21.4 a player's Inventory also lists the armor (Slot 100-103) and offhand (-106) stacks. */
export function legacySelectorNbt(pattern: NbtCompound): NbtCompound {
  return pattern.value.has("Inventory")
    ? {type: "compound", value: new Map([...pattern.value].map(([key, tag]) => [key === "Inventory" ? legacyInventory : key, tag]))} : pattern;
}
