import type { ArgumentValue, NbtPathNode, TextFormat } from "../../command/arguments.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { dimensionId, type EntityTransform, type ExecutionHost, type Position, type Rotation, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { copyNbt, equalNbt, mergeNbt, removeNbtPath, setNbtPath } from "../../runtime/nbt-mutation.ts";
import { getNbtPath, matchesNbt } from "../../runtime/nbt-path.ts";
import { endsAtLegacyCount, readLegacyCount } from "../item/legacy-count.ts";
import { mannequinEquipment, mannequinJavaType } from "../entity/mannequin.ts";
import { prepareDisplay } from "../entity/display.ts";
import { isDisplayField, isDisplayType } from "../entity/display-schema.ts";
import type { TextSource } from "../text/resolve.ts";
import { isProbedEquipmentPath, legacyEquipmentSlots, legacyInventory, legacyItemFields, probedEquipmentTypes } from "./equipment.ts";
import { itemPatternFields, matchesItemPattern, playerItemFields, unsupportedItemPattern } from "./item-pattern.ts";
import { itemComponentProblem } from "./source-stacks.ts";
import { entityFieldPath, entityFieldRejection, entityFields, entityFieldValue, isEntityField, updateEntityField, type EntityField, type EntityFieldUpdate, type EntityWrite } from "./fields.ts";

/**
 * Virtual NBT layer (design.md 5.7, #345): Java entity NBT assembled from host values instead of a saved compound.
 * Known top-level keys are resolved from the live entity or a Java-format value held by the host.
 */
export const virtualEntityKeys = ["Pos", "Rotation", "Motion", "UUID", "Dimension", ...entityFields] as const;
type VirtualKey = typeof virtualEntityKeys[number];
const transformKeys = ["Pos", "Rotation", "Motion"] as const;
type TransformKey = typeof transformKeys[number];
const isTransformKey = (key: string): key is TransformKey => (transformKeys as readonly string[]).includes(key);
const itemKeys = new Set(["equipment", "Inventory", legacyInventory, "EnderItems", "SelectedItem", "Item"]);
const itemDiagnostics = new Map([
  ["HandItems", "HandItems is a legacy field replaced by equipment in Java 1.21.5"],
  ["ArmorItems", "ArmorItems is a legacy field replaced by equipment in Java 1.21.5"],
  ["ArmorDropChances", "Bedrock has no per-entity equipment drop chance API"],
  ["HandDropChances", "Bedrock has no per-entity equipment drop chance API"],
  ["drop_chances", "Bedrock has no per-entity equipment drop chance API"],
  ["DisabledSlots", "Bedrock has no Java armor stand DisabledSlots bitmask"],
]);
const wholeComponents = "write Item.components as a value in the command, or copy the whole Item";
/** Components a path can go into: the runtime reads back their old value. */
const editableComponents = new Set(["minecraft:custom_data", "minecraft:custom_model_data", "minecraft:damage", "minecraft:enchantment_glint_override", "minecraft:item_name"]);

/** Why the runtime cannot write this path of the stack of a dropped item (#1353) or a frame (#1417). `from`: the value comes from another NBT source. */
function itemWriteProblem(path: readonly NbtPathNode[], remove: boolean, from: boolean): string | undefined {
  const [, field, component, ...rest] = path;
  if (!field) return;
  if (field.kind !== "key" || !["id", "count", "components"].includes(field.key)) return "writable fields of the Item of a dropped item or a frame are id, count and components";
  if (field.key !== "components") return component ? `Item.${field.key} has no fields` : undefined;
  if (!component) return remove || from ? wholeComponents : undefined;
  if (component.kind !== "key") return "name the component of the item";
  if (editableComponents.has(component.key)) return;
  const [index] = rest, lore = component.key === "minecraft:lore";
  if (!rest.length && (!remove || lore || component.key === "minecraft:custom_name") || lore && rest.length === 1 && index?.kind !== "key") return;
  return `item component ${component.key} cannot be ${remove ? "removed" : "edited in part"}`;
}

export function itemPathKey(path: readonly NbtPathNode[] | undefined): string | undefined {
  const first = path?.[0];
  if (first?.kind === "key" && (itemKeys.has(first.key) || legacyEquipmentSlots.has(first.key))) return first.key;
}

const uuidName = /^[0-9a-f]{1,8}-[0-9a-f]{1,4}-[0-9a-f]{1,4}-[0-9a-f]{1,4}-[0-9a-f]{1,12}$/i;
const playerVariables = new Set(["a", "p", "r"]);

/**
 * The Java entity type a target names: `minecraft:player` for players, the `type=` of a selector, or `self` for `@s`.
 * Undefined when the command does not say.
 */
export function targetEntityType(target: ArgumentValue | undefined, self?: string): string | undefined {
  if (target?.kind === "name") return uuidName.test(target.value) ? undefined : "minecraft:player";
  if (target?.kind !== "selector") return;
  const {variable, arguments: args} = target.selector;
  let type = playerVariables.has(variable) ? "minecraft:player" : variable === "s" ? self : undefined;
  for (const {key, negated, value} of args) {
    if (key === "type" && !negated && value.kind === "resource" && !value.tag) type = value.id.includes(":") ? value.id : `minecraft:${value.id}`;
  }
  return type;
}

/** Which entities the runtime reads an equipment path on (`readEquipment` in the host). Undefined for other paths. */
function equipmentReaders(path: readonly NbtPathNode[]): {field: string; player: boolean; probed: boolean} | undefined {
  const key = itemPathKey(path);
  if (key === "equipment") return {field: key, player: true, probed: isProbedEquipmentPath(path.slice(1))};
  if (!key || !legacyEquipmentSlots.has(key)) return;
  const field = [...legacyItemFields].find(([, internal]) => internal === key)?.[0] ?? key;
  const [selection, ...rest] = path.slice(1);
  // An id filter probes each slot; an index or the whole list reads empty slots (#382).
  const byId = selection?.kind === "filter" && selection.filter.type === "compound" && selection.filter.value.has("id");
  return {field, player: false, probed: !byId || isProbedEquipmentPath([{kind: "key", key: "mainhand"}, selection, ...rest])};
}

/** `HandItems[0].count`: without an id, `hasitem` answers only that the slot is empty (#1524). */
const readsUnnamedSlot = ([, selection, field]: readonly NbtPathNode[]): boolean => field !== undefined
  && !(selection?.kind === "filter" && selection.filter.type === "compound" && selection.filter.value.has("id"));

const unnamedSlot = "the runtime reads a field of a slot only through a filter with the item id; without one, the line fails when the slot holds an item";

const probedTypeList = [...probedEquipmentTypes].map(type => type.replace("minecraft:", "")).join(", ");
const probeShape = "a slot filter with a known id (and an int count) followed by id or count";

/**
 * Whether the runtime reads this equipment path on an entity of `type` (#1180). Players have the equippable component and
 * read any path; the probed types read only what `hasitem` answers; other types have neither. A `rejection` fails on the
 * named type. A `warning` is for an unknown type: the line runs, and fails when the target is not one that reads it.
 */
export function equipmentReadProblem(path: readonly NbtPathNode[] | undefined, type: string | undefined): {rejection: string} | {warning: string} | undefined {
  const [root, ...rest] = path ?? [];
  if (root?.kind === "filter" && root.filter.type === "compound") {
    const field = [...root.filter.value.keys()].find(key => playerItemFields.has(key));
    if (field && type && type !== "minecraft:player") return {rejection: `${field === "equipment" ? field : "Inventory"} of ${type} cannot be compared in a root filter`};
    const problem = equipmentReadProblem(rest, type);
    if (problem || field !== "equipment" || type) return problem;
    return {warning: "equipment: the runtime reads this path only when the target is a player; the line fails for other entities"};
  }
  const readers = path && equipmentReaders(path);
  if (!readers) return;
  const {field, player, probed} = readers;
  if (type === "minecraft:player") return player ? undefined : {rejection: `${field} of a player cannot be read; Java players keep their items in Inventory`};
  if (type && probedEquipmentTypes.has(type)) {
    if (probed && !player && readsUnnamedSlot(path)) return {warning: `${field}: ${unnamedSlot}`};
    return probed ? undefined : {rejection: `${field} of ${type} is read with hasitem, which needs ${probeShape}`};
  }
  if (type) return {rejection: `${field} of ${type} cannot be read: Bedrock gives it no equippable component, and slot probes are verified only on ${probedTypeList}`};
  const readable = [player && "a player", probed && `one of ${probedTypeList}`].filter(Boolean).join(" or ");
  return {warning: `${field}: the runtime reads this path only when the target is ${readable}; the line fails for other entities${!player && readsUnnamedSlot(path) ? `, and ${unnamedSlot}` : ""}`};
}

/** The rejection of {@link equipmentReadProblem} for a read through a target. */
export function equipmentTargetRejection(path: readonly NbtPathNode[] | undefined, target: ArgumentValue | undefined, self?: string): string | undefined {
  const problem = equipmentReadProblem(path, targetEntityType(target, self));
  return problem && "rejection" in problem ? problem.rejection : undefined;
}

/** The only type whose whole NBT the runtime puts together (#1497). */
export const itemType = "minecraft:item";
/** What the whole NBT of a dropped item holds here. Java also saves keys that the host cannot read, and those are left out. */
const wholeItemKeys = ["Pos", "Motion", "Rotation", "UUID", "Tags", "CustomName", "Fire", "OnGround", "NoGravity", "Owner", "Thrower", "PickupDelay", "Age"] as const;
/** Java loads these from a root merge but keeps the UUID of the entity and finds the ground again in the next tick. */
const settledItemKeys: ReadonlySet<string> = new Set(["UUID", "OnGround"]);
export const isSettledItemKey = (type: string | undefined, key: string): boolean => type === itemType && settledItemKeys.has(key);

export type VirtualRead = {ok: true; value: NbtTag} | {ok: false; error: string};

/** Why a path is outside the virtual layer, or undefined when it can be read. `text` is the path as written. */
export function unsupportedEntityPath(path: readonly NbtPathNode[] | undefined, text = ""): string | undefined {
  if (!path) return "reading an entity's whole NBT is not supported";
  const [first, second, ...rest] = path;
  if (first?.kind === "key" && itemDiagnostics.has(first.key)) return `${first.key}: ${itemDiagnostics.get(first.key)}`;
  // The host reads only some item components (#1190).
  if (itemPathKey(path)) return itemComponentProblem(path);
  if (first?.kind === "key") {
    const reason = entityFieldRejection(first.key, false);
    if (reason) return reason;
    if (isEntityField(first.key) && entityFieldPath(first.key, path.slice(1), false)) return;
    if ((isTransformKey(first.key) || first.key === "UUID") && !rest.length && (!second || second.kind === "index")) return;
    if (first.key === "Dimension" && !second) return;
  }
  return `entity NBT path ${text || (first?.kind === "key" ? first.key : "(unnamed)")} is not supported; readable keys are ${virtualEntityKeys.join(", ")}`;
}

function rootValue(host: ExecutionHost | undefined, entity: RuntimeEntity, key: VirtualKey, textFormat?: TextFormat): VirtualRead {
  if (isEntityField(key)) {
    const field = host?.readEntityField?.(entity.id, key);
    if (field === undefined) return {ok: false, error: `unsupported entity NBT: ${key} is unavailable from the host`};
    if ("error" in field) return {ok: false, error: field.error};
    const value = entityFieldValue(key, field.value, textFormat);
    return value ? {ok: true, value} : {ok: false, error: "no elements match the path"};
  }
  switch (key) {
    case "Pos": return {ok: true, value: nbt.list("double", entity.position.map(nbt.double))};
    // Java stores rotations as floats; scaled reads see the float's exact value (12.7f * 10 floors to 126).
    // -0 becomes 0: Java's float tags compare them as equal and the recorded JSON cannot tell them apart.
    case "Rotation": return {ok: true, value: nbt.list("float", entity.rotation.map(angle => nbt.float(Math.fround(angle) || 0)))};
    case "Motion": {
      const motion = host?.entityMotion?.(entity.id);
      return motion ? {ok: true, value: nbt.list("double", motion.map(nbt.double))} : {ok: false, error: "unsupported entity NBT: Motion is unavailable from the host"};
    }
    case "UUID": {
      const uuid = host?.entityUuid?.(entity.id);
      return uuid ? {ok: true, value: {type: "intArray", value: Int32Array.from(uuid)}} : {ok: false, error: "unsupported entity NBT: the host holds no Java UUID for the entity"};
    }
    case "Dimension": return entity.type === "minecraft:player"
      ? {ok: true, value: nbt.string(dimensionId(entity.dimension))}
      : {ok: false, error: "no elements match the path"};
  }
}

export function unsupportedEntityWrite(path: readonly NbtPathNode[] | undefined, remove = false, from = false): string | undefined {
  const [first, second, ...rest] = path ?? [];
  if (first?.kind === "key" && itemDiagnostics.has(first.key)) return itemDiagnostics.get(first.key);
  const item = itemPathKey(path);
  if (item === "Item") return itemWriteProblem(path!, remove, from);
  if (item && legacyEquipmentSlots.has(item)) {
    if (remove) return "removing a legacy equipment list or its elements is unsupported";
    // `replaceitem` writes whole slots.
    if (second && (second.kind !== "index" || rest.length)) return "a legacy equipment list takes a whole stack at an index, or the whole list";
  }
  if (item === "SelectedItem" || item === "EnderItems") return "Java player NBT cannot be modified";
  if (item) return itemComponentProblem(path!);
  if (first?.kind === "key") {
    const reason = entityFieldRejection(first.key, true);
    if (reason) return reason;
    if (remove && first.key === "variant") return "variant: removing a painting's variant is unsupported";
    if (isEntityField(first.key) && entityFieldPath(first.key, path!.slice(1), true)) return;
  }
  if (remove) return "removable paths include CustomName, Tags (including list elements), Fire, Health, Invulnerable, Owner, Thrower, PickupDelay, Age, armor stand Invisible and NoGravity, NoAI of some walking mobs, copper golem weather_state, supported inventory entries, the Item of dropped items and frames and its parts";
  if (first?.kind !== "key" || !isTransformKey(first.key) || rest.length || (second && second.kind !== "index" && second.kind !== "all")) {
    return "writable fields include Pos, Rotation, Motion, Tags, CustomName, Fire, Health, Invulnerable, Owner, Thrower, PickupDelay, Age, armor stand Invisible and NoGravity, NoAI of some walking mobs, copper golem weather_state, painting variant, the Item of dropped items and frames, and supported equipment and inventory paths";
  }
}

const fail = (error: string): ExecutionResult => ({success: false, error});
function numeric(tag: NbtTag): number {
  if (tag.type === "float") return Math.fround(tag.value);
  return typeof tag.value === "number" || typeof tag.value === "bigint" ? Number(tag.value) : NaN;
}

/** Display fields belong to the whole NBT of a display. Java loads it all again after a write, so it is normalized as one. */
function displayEditor(host: ExecutionHost | undefined, entity: RuntimeEntity, textFormat: TextFormat | undefined) {
  const display = isDisplayType(entity.type);
  let root: NbtCompound | undefined, previous: NbtCompound | undefined, textWritten = false;
  return {
    owns: (key: string) => isDisplayField(key) || display && (key === "width" || key === "height"),
    write(key: EntityField, {path, value, edit}: EntityWrite, merge: boolean): number | string {
      if (!display && key === "item" && /^minecraft:(?:(?:spectral_)?arrow|trident)$/.test(entity.type)) return `unsupported entity NBT: item of ${entity.type} is not available`;
      if (!root) {
        previous = display ? host?.readDisplayNbt?.(entity.id) : nbt.compound({});
        if (!previous || display && !host?.writeEntityFields) return `unsupported entity NBT: host cannot update ${key}`;
        root = copyNbt(previous) as NbtCompound;
        const text = entityFieldValue("text", previous.value.get("text"), textFormat);
        if (text) root.value.set("text", copyNbt(text));
      }
      textWritten ||= key === "text";
      if (edit) return edit(root);
      if (!value) return removeNbtPath(root, path);
      const current = root.value.get(key);
      return merge && current?.type === "compound" && value.type === "compound" ? Number(mergeNbt(current, value)) : setNbtPath(root, path, value, {mixed: true});
    },
    /** Java accepts a field the entity does not have and ignores it (scenarios/datapack/display-nbt). */
    finish(source: (() => TextSource | undefined) | undefined): NbtCompound | undefined {
      if (!display || !root || !previous) return;
      if (!textWritten) root.value.delete("text");
      const texts = textWritten && root.value.has("text") ? source?.() : undefined;
      return prepareDisplay(entity.type, root, textFormat, {previous, ...(texts && {source: texts})});
    },
  };
}

/** Validate and collect the entire update before handing any fields to the host. */
export function writeVirtualEntity(
  host: ExecutionHost | undefined,
  entity: RuntimeEntity,
  writes: readonly EntityWrite[],
  merge = false,
  textFormat?: TextFormat,
  textSource?: () => TextSource | undefined,
): ExecutionResult {
  if (entity.type === "minecraft:player") return fail("player NBT cannot be modified");
  const display = displayEditor(host, entity, textFormat);
  const mannequinMerge = merge && entity.type === mannequinJavaType;
  let changed = 0, stack: EntityWrite | undefined;
  if (merge && entity.type === itemType) {
    const rest: EntityWrite[] = [];
    for (const write of writes) {
      const [first] = write.path, key = first?.kind === "key" ? first.key : "";
      if (key === "Item") stack = write;
      else if (isSettledItemKey(entity.type, key)) {
        const current = rootValue(host, entity, key as VirtualKey);
        if (!current.ok || !write.value || !equalNbt(current.value, write.value)) changed++;
      } else rest.push(write);
    }
    writes = rest;
  }
  if (!mannequinMerge && writes.some(({path}) => itemPathKey(path))) {
    const entry = writes[0];
    if (writes.length !== 1 || !entry) return fail("unsupported entity NBT: mixed-field item merges cannot be applied atomically");
    const reason = unsupportedEntityWrite(entry.path, entry.value === undefined && !entry.edit);
    if (reason) return fail(`unsupported entity NBT: ${reason}`);
    if (entry.edit && itemPathKey(entry.path) !== "Item") return fail("unsupported entity NBT: equipment and inventories support only set, merge and remove");
    return host?.writeEntityItemNbt?.(entity.id, entry.path, entry.value, merge, {textFormat, blocks: entry.blocks, edit: entry.edit})
      ?? fail("unsupported entity NBT: host cannot update item fields");
  }
  const transform: EntityTransform = {};
  const fields: EntityFieldUpdate = {};
  for (const write of writes) {
    const {path, value, edit} = write;
    const reason = unsupportedEntityWrite(path, value === undefined && !edit);
    if (reason) return fail(`unsupported entity NBT: ${reason}`);
    const key = (path[0] as {key: TransformKey | EntityField | "equipment"}).key;
    if (mannequinMerge && key === "equipment") {
      if (!host?.writeEntityFields || path.length !== 1) return fail("mannequin equipment merge requires a whole equipment compound");
      const {item, clear} = mannequinEquipment(value);
      if (item || clear) {
        fields.mannequinMainhand = item ?? null;
        changed++;
      }
      continue;
    }
    if (key === "equipment" || itemPathKey(path)) return fail("unsupported item merge");
    if (isEntityField(key) && display.owns(key)) {
      const count = display.write(key, write, merge);
      if (typeof count === "string") return fail(count);
      changed += count;
      continue;
    }
    if (isEntityField(key)) {
      const current = host?.readEntityField?.(entity.id, key);
      if (!current || !host?.writeEntityFields) return fail(`unsupported entity NBT: host cannot update ${key}`);
      if ("error" in current && !current.writable) return fail(current.error);
      const count = updateEntityField(fields, key, write, "error" in current ? undefined : current.value, merge, textFormat, entity.type);
      if (typeof count === "string") return fail(count);
      changed += count;
      continue;
    }
    if (!host?.writeEntityTransform || !value) return fail("unsupported entity NBT: host cannot update transforms");
    const part = path[1];
    const current = rootValue(host, entity, key);
    if (!current.ok) return fail(current.error);
    if (current.value.type !== "list") return fail("invalid entity NBT vector");
    const before = current.value.value;
    const after = [...before];
    let count = 0;
    if (!part) {
      if (value.type !== "list" || value.value.length !== before.length) return fail(`invalid entity NBT: ${key} requires ${before.length} numbers`);
      // SNBT represents mixed-type list elements as anonymous wrappers.
      after.splice(0, after.length, ...value.value.map(tag => tag.type === "compound" && tag.value.size === 1 ? tag.value.get("") ?? tag : tag));
      count = after.some((tag, i) => tag.type !== before[i]!.type || numeric(tag) !== numeric(before[i]!)) ? 1 : 0;
    } else {
      const index = part.kind === "index" ? (part.index < 0 ? before.length + part.index : part.index) : undefined;
      for (const [i, tag] of before.entries()) {
        if (index !== undefined && i !== index) continue;
        if (tag.type !== value.type || numeric(tag) !== numeric(value)) {
          after[i] = value;
          count++;
        }
      }
    }
    const numbers = after.map(numeric);
    if (numbers.some(n => !Number.isFinite(n))) return fail(`invalid entity NBT: ${key} requires finite numbers`);
    if (!count) continue;
    changed += count;
    if (key === "Rotation") {
      const [yaw, pitch] = numbers.map(Math.fround) as Rotation;
      if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) return fail("invalid entity NBT: Rotation exceeds float range");
      transform.rotation = [yaw, Math.max(-90, Math.min(90, pitch % 360))];
    } else if (key === "Motion") {
      transform.motion = numbers.map(n => Math.abs(n) <= 10 ? n : 0) as Position;
    } else transform.position = numbers as Position;
  }
  if (stack) {
    // First, because the host can still refuse the stack. A new entity takes the place of the item and gets the other fields.
    const outcome = host?.writeEntityItemNbt?.(entity.id, stack.path, stack.value, true, {textFormat, blocks: stack.blocks})
      ?? fail("unsupported entity NBT: host cannot update item fields");
    if (outcome.success) {
      changed++;
      // Java removes an item of air, whatever its other fields are.
      const id = stack.value?.type === "compound" ? stack.value.value.get("id") : undefined;
      if (id?.type === "string" && ["air", "minecraft:air"].includes(id.value)) return {success: true, result: 1};
    } else if (outcome.error !== "nothing changed") return outcome;
  }
  if (!changed) return fail("nothing changed");
  try {
    const next = display.finish(textSource);
    if (next) fields.display = next;
  } catch (error) {
    return fail(`unsupported entity NBT: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (Object.keys(fields).length) {
    const outcome = host!.writeEntityFields!(entity.id, fields);
    if (!outcome.success) return outcome;
  }
  if (Object.keys(transform).length) {
    const outcome = host!.writeEntityTransform!(entity.id, transform);
    if (!outcome.success) return outcome;
  }
  return {success: true, result: merge ? 1 : changed};
}

const passengersKey = "Passengers";
/** `Passengers`, `Passengers[]` and `Passengers[0]`: whether there is one, not what its NBT holds (#1426). */
const isPassengerPath = ([first, second, ...rest]: readonly NbtPathNode[]): boolean => first?.kind === "key" && first.key === passengersKey
  && !rest.length && (!second || second.kind === "index" || second.kind === "all");

/** The entities of `execute on passengers`, without the players, which Java does not save with their vehicle. */
function matchPassengers(host: ExecutionHost | undefined, entity: RuntimeEntity, path: readonly NbtPathNode[]): VirtualMatches {
  const riders = host?.relatedEntities?.(entity.id, "passengers")?.filter(id => host.entityById?.(id)?.type !== "minecraft:player");
  if (!riders) return {ok: false, error: `unsupported entity NBT: ${passengersKey} is unavailable from the host`};
  return {ok: true, values: riders.length ? getNbtPath(nbt.list("compound", riders.map(() => nbt.compound({}))), path.slice(1)) : []};
}

/** A root predicate can inspect a subset of the Java fields without assembling the whole entity tag. */
export function unsupportedEntityCondition(path: readonly NbtPathNode[]): string | undefined {
  const [first, ...rest] = path;
  if (isPassengerPath(path)) return;
  if (first?.kind !== "filter" || first.filter.type !== "compound") return unsupportedEntityPath(path);
  for (const [key, tag] of first.filter.value) {
    if (itemPatternFields.has(key)) {
      const problem = unsupportedItemPattern(key, tag);
      if (problem) return `the root filter ${problem}`;
      continue;
    }
    const field = [{kind: "key", key}] as const;
    if (itemPathKey(field)) return `the root filter cannot read ${key}`;
    const reason = unsupportedEntityPath(field, key);
    if (reason) return reason;
  }
  if (rest.length) return unsupportedEntityPath(rest);
}

type VirtualMatches = {ok: true; values: NbtTag[]} | Extract<VirtualRead, {ok: false}>;

/** The readable part of a dropped item's whole NBT (#1497). A key that the host cannot read is left out. */
function wholeItem(host: ExecutionHost | undefined, entity: RuntimeEntity, textFormat: TextFormat | undefined): VirtualMatches {
  const items = host?.readEntityItemNbt?.(entity.id, [{kind: "key", key: "Item"}], {textFormat});
  if (!items) return {ok: false, error: "unsupported entity NBT: host cannot read item fields"};
  // A copy without its stack would pass for another item.
  if (!items.ok) return items;
  const root = nbt.compound({});
  for (const key of wholeItemKeys) {
    const value = rootValue(host, entity, key, textFormat);
    if (value.ok) root.value.set(key, value.value);
  }
  const [item] = items.values;
  if (item) root.value.set("Item", item);
  return {ok: true, values: [root]};
}

/** Read the matches for a supported path, or the whole NBT for an empty one. Only ordinary absence produces an empty list. */
export function matchVirtualEntityPath(host: ExecutionHost | undefined, entity: RuntimeEntity, path: readonly NbtPathNode[], textFormat?: TextFormat): VirtualMatches {
  if (!path.length) return entity.type === itemType ? wholeItem(host, entity, textFormat) : {ok: false, error: `unsupported entity NBT: ${unsupportedEntityPath(undefined)}`};
  if (itemPathKey(path)) {
    const read = host?.readEntityItemNbt?.(entity.id, path) ?? {ok: false, error: "unsupported entity NBT: host cannot read item fields"};
    return read.ok && endsAtLegacyCount(path) ? {ok: true, values: read.values.map(readLegacyCount)} : read;
  }
  if (isPassengerPath(path)) return matchPassengers(host, entity, path);
  const [first, ...rest] = path;
  if (first?.kind === "filter" && first.filter.type === "compound") {
    const root = nbt.compound({}), fields = nbt.compound({}), items: [string, NbtTag][] = [];
    for (const [key, tag] of first.filter.value) {
      if (itemPatternFields.has(key)) items.push([key, tag]);
      else fields.value.set(key, tag);
    }
    const itemRest = itemPathKey(rest) !== undefined;
    const keys = new Set(fields.value.keys());
    if (rest[0]?.kind === "key" && !itemRest) keys.add(rest[0].key);
    for (const key of keys) {
      const value = rootValue(host, entity, key as VirtualKey, textFormat);
      if (value.ok) root.value.set(key, value.value);
      else if (value.error !== "no elements match the path") return value;
    }
    if (!matchesNbt(root, fields, first.looseLists)) return {ok: true, values: []};
    // The host compares each stack, as for `nbt=` selectors (#1424).
    for (const [key, tag] of items) {
      const matched = matchesItemPattern(host, entity, key, tag, first.looseLists);
      if (typeof matched === "string") return {ok: false, error: matched};
      if (!matched) return {ok: true, values: []};
    }
    return itemRest ? matchVirtualEntityPath(host, entity, rest, textFormat) : {ok: true, values: getNbtPath(root, rest)};
  }
  if (first?.kind !== "key" || !(virtualEntityKeys as readonly string[]).includes(first.key)) return {ok: false, error: "unsupported entity NBT path"};
  const root = rootValue(host, entity, first.key as VirtualKey, textFormat);
  if (!root.ok) return root.error === "no elements match the path" ? {ok: true, values: []} : root;
  return {ok: true, values: getNbtPath(root.value, rest)};
}
