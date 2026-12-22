import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { child } from "../../java/world.ts";
import { javaEquipment, type EquipmentItem, type InitialStateIssue } from "./initial-equipment.ts";

export const mannequinJavaType = "minecraft:mannequin";
export const mannequinType = "je2be:mannequin";
export const mannequinPoseProperty = "je2be:pose";
export type MannequinPose = "standing" | "crouching";

export const isMannequinPose = (value: unknown): value is MannequinPose => value === "standing" || value === "crouching";
const approximation = (field: string, reason: string): InitialStateIssue => ({field, reason, approximation: true});
const integerTrue = (tag: NbtTag | undefined) => tag && typeof tag.value === "number" && tag.value !== 0;

/** The pack only represents the main hand. Item components are approximated by the plain Bedrock stack. */
export function mannequinEquipment(value: NbtTag | undefined): {item?: EquipmentItem; clear?: true; issues: InitialStateIssue[]} {
  if (!value) return {issues: []};
  if (value.type !== "compound") return {issues: [{field: "equipment", reason: "expected a compound"}]};
  const issues = [...value.value.keys()].filter(key => key !== "mainhand")
    .map(key => ({field: `equipment.${key}`, reason: "mannequin supports only mainhand"}));
  const stack = child(value, "mainhand");
  if (!stack) return {issues};
  const id = child(stack, "id");
  const count = child(stack, "count");
  if (stack.type === "compound" && (id?.value === "minecraft:air" || id?.value === "air" || (typeof count?.value === "number" && count.value <= 0))) {
    return {clear: true, issues};
  }
  const {items, issues: itemIssues} = javaEquipment(nbt.compound({mainhand: stack}), undefined, undefined);
  issues.push(...itemIssues);
  const item = items[0];
  if (!item) {
    issues.push({field: "equipment.mainhand", reason: "expected a complete item stack or air"});
    return {issues};
  }
  if (item.damage !== undefined) issues.push(approximation("equipment.mainhand", "durability is omitted"));
  return {item: {slot: item.slot, type: item.type, count: item.count}, issues};
}

const initialKeys = new Set(["pose", "attributes", "Attributes", "profile", "immovable", "Invulnerable", "equipment"]);
export const isMannequinInitialKey = (key: string) => initialKeys.has(key);

export function mannequinInitialState(source: NbtCompound) {
  const issues: InitialStateIssue[] = [];
  const rawPose = child(source, "pose");
  const pose = isMannequinPose(rawPose?.value) ? rawPose.value : "standing";
  if (rawPose && !isMannequinPose(rawPose.value)) issues.push(approximation("pose", "unsupported mannequin pose uses standing"));
  let scale: 1 | 1.2 = 1;
  const attributes = child(source, "attributes") ?? child(source, "Attributes");
  if (attributes?.type === "list") for (const attribute of attributes.value) {
    const id = child(attribute, "id") ?? child(attribute, "Name");
    if (typeof id?.value !== "string" || !/^(minecraft:)?(generic\.)?scale$/.test(id.value)) {
      issues.push({field: "attributes", reason: "only the mannequin scale attribute is supported"});
      continue;
    }
    const base = (child(attribute, "base") ?? child(attribute, "Base"))?.value;
    const modifiers = child(attribute, "modifiers") ?? child(attribute, "Modifiers");
    if (base === 1.2) scale = 1.2;
    if (base !== 1 && base !== 1.2 || modifiers && (modifiers.type !== "list" || modifiers.value.length)) {
      issues.push(approximation("attributes", "only base scales 1 and 1.2 are supported; attribute modifiers are omitted"));
    }
  }
  else if (attributes) issues.push({field: "attributes", reason: "expected an attribute list"});
  if (source.value.has("profile")) issues.push(approximation("profile", "external textures and UUID skins use the bundled fixed skin"));
  if (!integerTrue(child(source, "immovable"))) issues.push(approximation("immovable", "mannequins have no gravity or push response"));
  if (!integerTrue(child(source, "Invulnerable"))) issues.push(approximation("Invulnerable", "mannequins suppress ordinary damage; explicit kill still works"));
  const {item, issues: equipmentIssues} = mannequinEquipment(child(source, "equipment"));
  issues.push(...equipmentIssues);
  return {state: {persistent: true, mannequin: {pose, scale}, equipment: item ? [item] : []}, issues};
}
