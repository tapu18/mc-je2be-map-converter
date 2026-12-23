import type { NbtTag } from "../../nbt/nbt.ts";

/** `slot` is the Script API equipment slot name. */
export interface EquipmentItem { slot: string; type: string; count: number; damage?: number }
export interface InitialStateIssue { field: string; reason: string; approximation?: true }

const at = (tag: NbtTag | undefined, key: string) => tag?.type === "compound" ? tag.value.get(key) : undefined;
const listOf = (tag: NbtTag | undefined) => tag?.type === "list" ? tag.value : [];

/**
 * Equipment shared by summon and saved-entity placement. `equipment` is the 1.21.5+ compound; saved entities from
 * older worlds pass the fixed-length ArmorItems / HandItems lists instead. Item IDs stay Java IDs.
 */
export function javaEquipment(modern: NbtTag | undefined, armor: NbtTag | undefined, hands: NbtTag | undefined): {items: EquipmentItem[]; issues: InitialStateIssue[]} {
  const armorItems = listOf(armor), handItems = listOf(hands);
  const slots: [string, NbtTag | undefined][] = [
    ["Head", at(modern, "head") ?? armorItems[3]], ["Chest", at(modern, "chest") ?? armorItems[2]],
    ["Legs", at(modern, "legs") ?? armorItems[1]], ["Feet", at(modern, "feet") ?? armorItems[0]],
    ["Mainhand", at(modern, "mainhand") ?? handItems[0]], ["Offhand", at(modern, "offhand") ?? handItems[1]],
    ["Body", at(modern, "body")], ["Saddle", at(modern, "saddle")],
  ];
  const items: EquipmentItem[] = [];
  const issues: InitialStateIssue[] = [];
  for (const [slot, stack] of slots) {
    const idTag = at(stack, "id");
    const raw = idTag?.type === "string" ? idTag.value : undefined;
    const id = raw && !raw.includes(":") ? `minecraft:${raw}` : raw;
    const countTag = at(stack, "count") ?? at(stack, "Count");
    const count = countTag === undefined ? 1 : typeof countTag.value === "number" ? countTag.value : NaN;
    if (!id || id === "minecraft:air" || count <= 0) continue;
    const field = `equipment.${slot}`;
    if (!/^minecraft:[a-z0-9_]+$/.test(id) || !Number.isSafeInteger(count) || slot === "Body" || slot === "Saddle") {
      issues.push({field, reason: `${id} のスロットまたはデータ値は未対応`});
      continue;
    }
    const components = at(stack, "components");
    const damageTag = at(components, "minecraft:damage");
    const damage = typeof damageTag?.value === "number" && Number.isFinite(damageTag.value) ? damageTag.value : undefined;
    if ((components?.type === "compound" && [...components.value.keys()].some(key => key !== "minecraft:damage")) || at(stack, "tag")) {
      issues.push({field, reason: `${id} の追加データを省略`});
    }
    items.push({slot, type: id, count, ...(damage === undefined ? {} : {damage})});
  }
  return {items, issues};
}
