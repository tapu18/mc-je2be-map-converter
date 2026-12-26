import { isMannequinPose, mannequinJavaType, type MannequinPose } from "../entity/mannequin.ts";
import type { EquipmentItem } from "../entity/initial-equipment.ts";
import { displayFields, isDisplayField } from "../entity/display-schema.ts";
import { legacyFallDistance } from "./equipment.ts";
import type { ItemBlocks, NbtPathNode, TextFormat } from "../../command/arguments.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { copyNbt, mergeNbt, removeNbtPath, setNbtPath } from "../../runtime/nbt-mutation.ts";
import { componentJson, normalizeComponent, parseComponent } from "../text/component.ts";
import { toRawText } from "../text/rawtext.ts";
import { storageLists } from "../storage/runtime.ts";

export const entityFields = [...displayFields, "pose", "CustomName", "Tags", "Fire", "OnGround", "Invisible", "NoGravity", "data", "interaction", "attack", "width", "height", "response", "Health", "Invulnerable", "Owner", "Thrower", "PickupDelay", "Age", "fall_distance", "FallDistance", legacyFallDistance, "SleepTimer", "NoAI", "weather_state", "variant", "facing"] as const;
export type EntityField = typeof entityFields[number];
export const isEntityField = (key: string): key is EntityField => (entityFields as readonly string[]).includes(key);

/** Java oxidation states of a copper golem. Java loads any other value as `unaffected`. */
export const golemWeathers = ["unaffected", "exposed", "weathered", "oxidized"] as const;
export type GolemWeather = typeof golemWeathers[number];

/** Why `NoAI` of an entity Bedrock cannot stop is refused: by the converter when the target may be one, and by the host (#1179, #1295). */
export const noAiRejection = "NoAI: there is no generic setter to disable mob AI";

/** Fields holding lists or compounds that `data modify entity … append|prepend|insert|merge` can edit in place. */
export const isListEditable = (key: string): boolean => isDisplayField(key) || key === "data" || key === "Tags";

/** A path edit can change several matching tags, or report why it failed. */
export interface EntityWrite {
  path: readonly NbtPathNode[];
  value?: NbtTag;
  edit?: (root: NbtCompound) => number | string;
  /** The Bedrock blocks of `can_break` and `can_place_on` in `value`. */
  blocks?: ItemBlocks | undefined;
}

export interface EntityFieldUpdate {
  mannequinPose?: MannequinPose;
  mannequinMainhand?: EquipmentItem | null;
  name?: {component?: NbtTag; display: string};
  tags?: string[];
  fire?: number;
  invisible?: boolean;
  noGravity?: boolean;
  data?: NbtCompound;
  /** The whole virtual NBT of a display entity after the update, normalized. */
  display?: NbtCompound;
  /** Null restores the maximum, as Java does when the field is missing. The host clamps it to the Bedrock range. */
  health?: number | null;
  invulnerable?: boolean;
  /** Java UUIDs; null when the field is missing or is not a UUID. */
  owner?: readonly number[] | null;
  thrower?: readonly number[] | null;
  pickupDelay?: number;
  /** A 32-bit integer. Dropped items keep its low 16 bits. */
  age?: number;
  /** Copper golems only. */
  noAi?: boolean;
  /** Copper golems only. */
  weatherState?: GolemWeather;
  interactionFields?: Partial<Record<"interaction" | "attack" | "width" | "height" | "response", NbtTag | null>>;
  /** The namespaced variant of a painting. The host places a new painting in its place (#1181). */
  variant?: string;
}

const unavailable = new Map([
  ["Glowing", "the Java outline flag has no Bedrock equivalent"],
  ["Silent", "there is no generic setter for entity sounds"],
  ["Pose", "the joint angles of a Bedrock armor stand are not exposed to scripts"],
  ["PersistenceRequired", "Script API persistence is an initial spawn option"],
  ["CanPickUpLoot", "item pickup depends on the Bedrock entity behavior"],
  ["DeathLootTable", "the death loot table belongs to the Bedrock entity definition"],
  ["Fixed", "Java item frames are entities and Bedrock item frames are blocks"],
  ["FromBucket", "bucket origin is not exposed by the Bedrock entity API"],
  ["IsImmuneToZombification", "zombification immunity is not exposed by the Bedrock entity API"],
  ["CanBreakDoors", "door breaking depends on the Bedrock entity behavior"],
  ["Sitting", "the Java ordered-to-sit flag is not exposed by the Bedrock entity API"],
]);

export function entityFieldRejection(key: string, write: boolean): string | undefined {
  if (key === "OnGround" && write) return "OnGround: the Bedrock API can only observe physical contact with the ground";
  if (write && (key === "fall_distance" || key === "FallDistance" || key === legacyFallDistance)) {
    return `${key === legacyFallDistance ? "FallDistance" : key}: physical fall distance is unavailable in the Bedrock Script API for writing`;
  }
  if (write && key === "SleepTimer") return "SleepTimer: the Bedrock Script API can only observe sleep";
  if (write && key === "facing") return "facing: the runtime cannot turn a painting to another wall";
  const reason = unavailable.get(key);
  if (reason) return `${key}: ${reason}`;
}

export function entityFieldPath(key: EntityField, parts: readonly NbtPathNode[], write: boolean): boolean {
  if (isDisplayField(key)) return true;
  if (["data", "interaction", "attack"].includes(key)) return true;
  if (!parts.length) return true;
  if (key === "CustomName") return !write;
  if (key === "Owner" || key === "Thrower") return !write && parts.length === 1 && parts[0]?.kind === "index";
  return key === "Tags" && parts.length === 1 && (parts[0]?.kind === "index" || parts[0]?.kind === "all");
}

/** Emit the name in the querying command's Java text format. */
export function entityFieldValue(key: EntityField, value: NbtTag | undefined, textFormat: TextFormat | undefined): NbtTag | undefined {
  return (key === "CustomName" || key === "text") && value && textFormat === "json" ? nbt.string(JSON.stringify(componentJson(value))) : value;
}

const numericTag = (tag: NbtTag | undefined): number | undefined =>
  typeof tag?.value === "number" ? tag.value : typeof tag?.value === "bigint" ? Number(BigInt.asIntN(32, tag.value)) : undefined;

/** SNBT represents mixed-type list elements as anonymous wrappers. */
const unwrapElement = (tag: NbtTag): NbtTag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag;

/** Java reads a UUID from an int array or a list of four numbers and ignores anything else. */
function uuidParts(tag: NbtTag | undefined): readonly number[] | null {
  const parts = tag?.type === "intArray" ? [...tag.value] : tag?.type === "list" ? tag.value.map(part => numericTag(part) ?? NaN) : [];
  return parts.length === 4 && parts.every(Number.isFinite) ? parts.map(part => part | 0) : null;
}

export function updateEntityField(
  update: EntityFieldUpdate, key: EntityField, {path, value, edit}: EntityWrite, before: NbtTag | undefined, merge: boolean, textFormat: TextFormat | undefined, entityType: string,
): number | string {
  const rejection = entityFieldRejection(key, true);
  if (rejection) return rejection;
  const interactionData = key === "data" && entityType === "minecraft:interaction";
  if (edit && !isListEditable(key)) return `unsupported entity NBT: ${key} supports only set, merge and remove`;
  const old = entityFieldValue(key, before, textFormat);
  const root = nbt.compound(old ? {[key]: copyNbt(old)} : {});
  const current = root.value.get(key);
  let changed: number | string;
  if (edit) changed = edit(root);
  else if (!value) changed = removeNbtPath(root, path);
  else if (merge && current?.type === "compound" && value.type === "compound") changed = Number(mergeNbt(current, value));
  else changed = setNbtPath(root, path, value, storageLists(textFormat));
  if (typeof changed === "string" || !changed) return changed;
  const next = root.value.get(key);
  if (["interaction", "attack", "width", "height", "response"].includes(key)) {
    let normalized = next;
    if (key === "width" || key === "height") {
      if (next && (typeof next.value !== "number" || !Number.isFinite(next.value) || next.value < 0)) return `${key}: expected a finite nonnegative number`;
      normalized = nbt.float(Math.fround(Number(next?.value ?? 1)));
    } else if (key === "response") {
      if (next && typeof next.value !== "number") return "response: expected a numeric boolean";
      normalized = nbt.byte(next?.value ? 1 : 0);
    } else if (next && next.type !== "compound") return `${key}: expected a compound`;
    (update.interactionFields ??= {})[key as "interaction" | "attack" | "width" | "height" | "response"] = normalized ?? null;
  } else if (key === "pose") {
    if (entityType === mannequinJavaType) update.mannequinPose = isMannequinPose(next?.value) ? next.value : "standing";
  } else if (key === "data") {
    // Java 26.3 accepts the edit, then discards non-compound interaction data when loading it.
    if (next && next.type !== "compound" && !interactionData) return "data: expected a compound";
    update.data = next?.type === "compound" ? next : nbt.compound({});
  } else if (key === "CustomName") {
    if (!next) {
      update.name = {display: ""};
      return changed;
    }
    if (textFormat === "json" && next.type !== "string") return "CustomName: legacy entity NBT requires a JSON string";
    const parsed = parseComponent(next, textFormat);
    if (!parsed) return "CustomName: invalid legacy JSON component";
    const component = normalizeComponent(parsed);
    const converted = toRawText(component, {selector: () => ({ok: false, message: "dynamic selectors are unsupported in entity names"})});
    if (converted.issues.some(issue => issue.severity === "unsupported") || converted.rawtext.rawtext.some(part => part.text === undefined)) {
      return "unsupported entity NBT: CustomName requires a static text component for nameTag";
    }
    update.name = {component, display: converted.rawtext.rawtext.map(part => part.text).join("")};
  } else if (key === "Tags") {
    if (next && next.type !== "list") return "Tags: expected a list of strings";
    // Java 26.3 skips the elements that are not strings (scenarios/datapack/entity-nbt-modify).
    const tags = (next?.value ?? []).map(unwrapElement).flatMap(tag => tag.type === "string" ? [tag.value] : []);
    // Java also accepts empty and longer tags, which Bedrock cannot hold.
    if (tags.some(tag => !tag.length || tag.length >= 256)) return "unsupported entity NBT: Bedrock tags must be nonempty and shorter than 256 characters";
    update.tags = [...new Set(tags)];
    if (update.tags.length > 1024) return "Tags: Java supports at most 1024 distinct tags";
  } else if (key === "Health") {
    const health = numericTag(next);
    if (next && (health === undefined || !Number.isFinite(health))) return "Health: expected a finite number";
    update.health = health === undefined ? null : Math.fround(health);
  } else if (key === "Invulnerable") {
    update.invulnerable = Boolean(Math.trunc(numericTag(next) ?? 0) << 24);
  } else if (key === "NoAI") {
    update.noAi = Boolean(Math.trunc(numericTag(next) ?? 0) << 24);
  } else if (key === "weather_state") {
    update.weatherState = golemWeathers.find(state => next?.type === "string" && next.value === state) ?? "unaffected";
  } else if (key === "Owner") {
    update.owner = uuidParts(next);
  } else if (key === "Thrower") {
    update.thrower = uuidParts(next);
  } else if (key === "PickupDelay") {
    update.pickupDelay = (numericTag(next) ?? 0) << 16 >> 16;
  } else if (key === "Age") {
    update.age = Math.max(-2147483648, Math.min(2147483647, Math.floor(numericTag(next) ?? 0))) | 0;
  } else if (key === "variant") {
    if (next?.type !== "string") return "variant: expected a namespaced painting variant";
    update.variant = next.value.includes(":") ? next.value : "minecraft:" + next.value;
  } else if (key === "Invisible" || key === "NoGravity") {
    if (next && (next.type !== "byte" && next.type !== "short" && next.type !== "int")) return `${key}: expected an integer boolean`;
    if (key === "Invisible") update.invisible = Boolean(next?.value);
    else update.noGravity = Boolean(next?.value);
  } else {
    const amount = next?.value ?? 0;
    if (typeof amount !== "number" && typeof amount !== "bigint") return "Fire: expected a numeric duration in ticks";
    update.fire = typeof amount === "bigint" ? Number(BigInt.asIntN(16, amount)) : (amount << 16) >> 16;
  }
  return changed;
}
