import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { child } from "../../java/world.ts";
import { javaEquipment, type EquipmentItem, type EquipmentReason, type InitialStateIssue } from "./initial-equipment.ts";

export const mannequinJavaType = "minecraft:mannequin";
export const mannequinType = "je2be:mannequin";
export const mannequinPoseProperty = "je2be:pose";
export type MannequinPose = "standing" | "crouching";

export const isMannequinPose = (value: unknown): value is MannequinPose => value === "standing" || value === "crouching";
/** Every reason of its own that a mannequin conversion returns. The converter has a report rule for each entry (#1301). */
export const mannequinReasons = {
  equipmentShape: "expected a compound",
  equipmentSlot: "mannequin supports only mainhand",
  equipmentItem: "expected a complete item stack or air",
  equipmentDamage: "durability is omitted",
  pose: "unsupported mannequin pose uses standing",
  attribute: "only the mannequin scale attribute is supported",
  attributeShape: "expected an attribute list",
  scale: "only base scales 1 and 1.2 are supported; attribute modifiers are omitted",
  profile: "external textures and UUID skins use the bundled fixed skin",
  immovable: "mannequins have no gravity or push response",
  invulnerable: "mannequins suppress ordinary damage; explicit kill still works",
} as const;
type MannequinIssue = InitialStateIssue<typeof mannequinReasons[keyof typeof mannequinReasons] | EquipmentReason>;
const approximation = (field: string, reason: MannequinIssue["reason"]): MannequinIssue => ({field, reason, approximation: true});
const integerTrue = (tag: NbtTag | undefined) => tag && typeof tag.value === "number" && tag.value !== 0;

/** The pack only represents the main hand. Item components are approximated by the plain Bedrock stack. */
export function mannequinEquipment(value: NbtTag | undefined): {item?: EquipmentItem; clear?: true; issues: MannequinIssue[]} {
  if (!value) return {issues: []};
  if (value.type !== "compound") return {issues: [{field: "equipment", reason: mannequinReasons.equipmentShape}]};
  const issues: MannequinIssue[] = [...value.value.keys()].filter(key => key !== "mainhand")
    .map(key => ({field: `equipment.${key}`, reason: mannequinReasons.equipmentSlot}));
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
    issues.push({field: "equipment.mainhand", reason: mannequinReasons.equipmentItem});
    return {issues};
  }
  if (item.damage !== undefined) issues.push(approximation("equipment.mainhand", mannequinReasons.equipmentDamage));
  return {item: {slot: item.slot, type: item.type, count: item.count}, issues};
}

const initialKeys = new Set(["pose", "attributes", "Attributes", "profile", "immovable", "Invulnerable", "equipment"]);
export const isMannequinInitialKey = (key: string) => initialKeys.has(key);

export function mannequinInitialState(source: NbtCompound) {
  const issues: MannequinIssue[] = [];
  const rawPose = child(source, "pose");
  const pose = isMannequinPose(rawPose?.value) ? rawPose.value : "standing";
  if (rawPose && !isMannequinPose(rawPose.value)) issues.push(approximation("pose", mannequinReasons.pose));
  let scale: 1 | 1.2 = 1;
  const attributes = child(source, "attributes") ?? child(source, "Attributes");
  if (attributes?.type === "list") for (const attribute of attributes.value) {
    const id = child(attribute, "id") ?? child(attribute, "Name");
    if (typeof id?.value !== "string" || !/^(minecraft:)?(generic\.)?scale$/.test(id.value)) {
      issues.push({field: "attributes", reason: mannequinReasons.attribute});
      continue;
    }
    const base = (child(attribute, "base") ?? child(attribute, "Base"))?.value;
    const modifiers = child(attribute, "modifiers") ?? child(attribute, "Modifiers");
    if (base === 1.2) scale = 1.2;
    if (base !== 1 && base !== 1.2 || modifiers && (modifiers.type !== "list" || modifiers.value.length)) {
      issues.push(approximation("attributes", mannequinReasons.scale));
    }
  }
  else if (attributes) issues.push({field: "attributes", reason: mannequinReasons.attributeShape});
  if (source.value.has("profile")) issues.push(approximation("profile", mannequinReasons.profile));
  if (!integerTrue(child(source, "immovable"))) issues.push(approximation("immovable", mannequinReasons.immovable));
  if (!integerTrue(child(source, "Invulnerable"))) issues.push(approximation("Invulnerable", mannequinReasons.invulnerable));
  const {item, issues: equipmentIssues} = mannequinEquipment(child(source, "equipment"));
  issues.push(...equipmentIssues);
  return {state: {persistent: true, mannequin: {pose, scale}, equipment: item ? [item] : []}, issues};
}
