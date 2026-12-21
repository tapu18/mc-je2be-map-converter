import { babyField } from "./babies.ts";
import type { TextFormat } from "../../command/arguments.ts";
import { serializeStorage } from "../../command/ir-codec.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { entityFieldRejection, noAiRejection, updateEntityField, type EntityFieldUpdate } from "../entity_nbt/fields.ts";

/** Shared by summon and saved-entity placement. Unsupported flags are never simulated by an inert property. */
export const initialEntityKeys = {
  Invulnerable: "unsupported", PersistenceRequired: "spawn", DeathLootTable: "unsupported", Invisible: "armor_stand",
  NoGravity: "armor_stand", Marker: "unsupported", Health: "health", Silent: "unsupported", NoAI: "copper_golem", CustomName: "name",
  active_effects: "unsupported", Small: "unsupported", ShowArms: "unsupported", NoBasePlate: "unsupported",
  CustomNameVisible: "unsupported", Pose: "unsupported", equipment: "equipment", Age: "baby", IsBaby: "baby",
} as const;
export interface EntityInitialState {
  persistent?: boolean;
  invisible?: boolean;
  noGravity?: boolean;
  noAi?: boolean;
  health?: number;
  /** Java's `Age` when it is not 0: negative for a baby (#1029). */
  age?: number;
  /** Java's `IsBaby`, on the types that never grow up. */
  baby?: true;
  name?: {display: string; stored?: string};
  /** Java item IDs. The host maps them to Bedrock IDs when it applies them. */
  equipment?: EquipmentItem[];
}
/** `slot` is the Script API equipment slot name. */
export interface EquipmentItem { slot: string; type: string; count: number; damage?: number }
export interface InitialStateIssue { field: string; reason: string; approximation?: true }

export function prepareEntityInitialState(type: string, source: NbtCompound, textFormat: TextFormat = "snbt") {
  const state: EntityInitialState = {};
  const issues: InitialStateIssue[] = [];
  const reject = (field: string, reason: string) => issues.push({field, reason});
  for (const [field, value] of source.value) {
    if (!Object.hasOwn(initialEntityKeys, field)) continue;
    const mode = initialEntityKeys[field as keyof typeof initialEntityKeys];
    if (mode === "unsupported") {
      reject(field, field === "Invulnerable" ? "Invulnerable: not applied to summoned or placed entities; write it with the data command" : entityFieldRejection(field, true) ?? `${field}: no generic Bedrock setter for this Java entity state`);
    } else if (mode === "copper_golem" && type !== "minecraft:copper_golem") {
      reject(field, noAiRejection);
    } else if (mode === "baby") {
      const read = babyField(type, field as "Age" | "IsBaby", value.value);
      if ("reason" in read) reject(field, read.reason);
      else Object.assign(state, read.state);
    } else if (mode === "name") {
      const update: EntityFieldUpdate = {};
      const result = updateEntityField(update, "CustomName", {path: [{kind: "key", key: "CustomName"}], value}, undefined, false, textFormat, type);
      if (typeof result === "string") reject(field, result);
      else if (update.name) state.name = {display: update.name.display, ...(update.name.component && {
        stored: serializeStorage(nbt.compound({name: update.name.component, display: nbt.string(update.name.display)})),
      })};
    } else if (mode === "equipment") {
      if (value.type !== "compound") { reject(field, "equipment: expected a compound"); continue; }
      const read = javaEquipment(value, undefined, undefined);
      state.equipment = read.items;
      issues.push(...read.issues);
    } else if (mode === "health") {
      if (typeof value.value !== "number" || !Number.isFinite(value.value) || value.value <= 0) reject(field, "Health: expected a finite positive health; dead entities cannot be initialized");
      else {
        state.health = value.value;
        issues.push({field, reason: "Health: clamped to the native Bedrock health range; maximum health and damage thresholds may differ, and entities without a health component cannot apply it", approximation: true});
      }
    } else {
      if (!["byte", "short", "int"].includes(value.type)) { reject(field, `${field}: expected an integer boolean`); continue; }
      if (mode === "copper_golem") state.noAi = Boolean(value.value);
      else if (mode === "spawn") state.persistent = Boolean(value.value);
      else if (type !== "minecraft:armor_stand") reject(field, `${field}: implemented for armor stands only`);
      else if (field === "NoGravity") state.noGravity = Boolean(value.value);
      else state.invisible = Boolean(value.value);
    }
  }
  return {state, issues};
}
export const initialStateWarning = ({field, reason, approximation}: InitialStateIssue) => `summon NBT ${approximation ? "近似" : "未対応"}キー: ${field} (${reason})`;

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
