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
