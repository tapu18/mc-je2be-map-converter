import { babyField } from "./babies.ts";
import type { TextFormat } from "../../command/arguments.ts";
import { serializeStorage } from "../../command/ir-codec.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { entityFieldRejection, updateEntityField, type EntityFieldUpdate } from "../entity_nbt/fields.ts";
import { canStopType, noAiTypeRejection } from "./no-ai.ts";

import { javaEquipment, type EquipmentItem, type InitialStateIssue } from "./initial-equipment.ts";
import { isMannequinInitialKey, mannequinInitialState, mannequinJavaType, type MannequinPose } from "./mannequin.ts";

export { equipmentReasons, javaEquipment, type EquipmentItem, type InitialStateIssue } from "./initial-equipment.ts";

/** Shared by summon and saved-entity placement. Unsupported flags are never simulated by an inert property. */
export const initialEntityKeys = {
  Invulnerable: "unsupported", PersistenceRequired: "spawn", DeathLootTable: "unsupported", Invisible: "armor_stand",
  NoGravity: "armor_stand", Marker: "unsupported", Health: "health", Silent: "unsupported", NoAI: "no_ai", CustomName: "name",
  active_effects: "unsupported", Small: "unsupported", ShowArms: "unsupported", NoBasePlate: "unsupported",
  CustomNameVisible: "unsupported", Pose: "unsupported", equipment: "equipment", Age: "baby", IsBaby: "baby",
} as const;
export interface EntityInitialState {
  persistent?: boolean;
  mannequin?: {pose: MannequinPose; scale: 1 | 1.2};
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
export function prepareEntityInitialState(type: string, source: NbtCompound, textFormat: TextFormat = "snbt") {
  const mannequin = type === mannequinJavaType ? mannequinInitialState(source) : undefined;
  const state: EntityInitialState = mannequin?.state ?? {};
  const issues: InitialStateIssue[] = mannequin?.issues ?? [];
  const reject = (field: string, reason: string) => issues.push({field, reason});
  for (const [field, value] of source.value) {
    if (mannequin && (field === "PersistenceRequired" || isMannequinInitialKey(field))) continue;
    if (!Object.hasOwn(initialEntityKeys, field)) continue;
    const mode = initialEntityKeys[field as keyof typeof initialEntityKeys];
    if (mode === "unsupported") {
      reject(field, field === "Invulnerable" ? "Invulnerable: not applied to summoned or placed entities; write it with the data command" : entityFieldRejection(field, true) ?? `${field}: no generic Bedrock setter for this Java entity state`);
    } else if (mode === "no_ai" && !canStopType(type)) {
      reject(field, noAiTypeRejection(type));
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
      if (mode === "no_ai") state.noAi = Boolean(value.value);
      else if (mode === "spawn") state.persistent = Boolean(value.value);
      else if (type !== "minecraft:armor_stand") reject(field, `${field}: implemented for armor stands only`);
      else if (field === "NoGravity") state.noGravity = Boolean(value.value);
      else state.invisible = Boolean(value.value);
    }
  }
  return {state, issues};
}
export const initialStateWarning = ({field, reason, approximation}: InitialStateIssue) => `summon NBT ${approximation ? "近似" : "未対応"}キー: ${field} (${reason})`;
