// The `lock` of containers (#1031): an item predicate that the main hand must match before the container opens.
// Bedrock has no such key, so the pack keeps the value. Java's rules: poc/container-lock/results.java.json.
// Shared by the converter and the game bundle. No parser or rewriter imports.
import type { MappingLookup } from "../../mappings/mappings.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { readItemTest, type ItemTest } from "../../runtime/item-predicate.ts";
import { numberListsToArrays } from "../../runtime/nbt-mutation.ts";
import { compactText } from "../text/nbt-format.ts";

/** One locked container. */
export interface ContainerLock {
  /** Bedrock block type without its lit or weathered form (`lockFamily`). Another block at the position has no lock. */
  id: string;
  /** The value as Java saves it, encoded with `serializeStorage`. */
  lock: string;
  /** The text of a `custom_name` is JSON in a string (before Java 1.21.5). */
  json?: true;
  /** The other half of a large chest saved in the Java world. Java opens it only when both halves allow it. */
  partner?: [number, number, number];
}

/** Locked containers keyed by `dimension x y z`. */
export type ContainerLockTable = [string, ContainerLock][];
export const containerLockKey = (dimension: string, [x, y, z]: readonly [number, number, number]) => `${dimension} ${x} ${y} ${z}`;

/** A lit furnace or a weathered copper chest is the same Java block entity, so it keeps its lock. */
export const lockFamily = (id: string): string => id.replace(/^minecraft:(?:lit_|(?:waxed_)?(?:exposed_|weathered_|oxidized_)?(?=copper_chest$))/, "minecraft:");

const namespaced = (id: string) => id.replace(/^(#?)(?=[^:]*$)/, "$1minecraft:");
const entries = (tag: NbtTag | undefined): [string, NbtTag][] => tag?.type === "compound" ? [...tag.value] : [];
const numeric = (tag: NbtTag | undefined): number | undefined => typeof tag?.value === "number" ? tag.value : undefined;

/** A text of only `text` is saved as a string. */
function plainText(tag: NbtTag): NbtTag {
  const text = tag.type === "compound" && tag.value.size === 1 ? tag.value.get("text") : undefined;
  return text?.type === "string" ? text : tag;
}

/**
 * The value Java saves after a command wrote `tag`, or undefined when the container has no lock. Java drops what it
 * cannot read; a predicate without conditions stays as `{}`, and any hand opens it.
 */
export function normalizeLock(tag: NbtTag | undefined, json: boolean): NbtCompound | undefined {
  if (tag?.type !== "compound") return;
  const lock = nbt.compound({});
  const items = tag.value.get("items"), count = tag.value.get("count");
  if (items?.type === "string") lock.value.set("items", nbt.string(namespaced(items.value)));
  else if (items?.type === "list" && items.value.every(item => item.type === "string")) {
    const ids = items.value.map(item => nbt.string(namespaced(item.value as string)));
    lock.value.set("items", ids.length === 1 ? ids[0]! : nbt.list(ids.length ? "string" : "end", ids));
  }
  const exact = numeric(count), min = numeric(new Map(entries(count)).get("min")), max = numeric(new Map(entries(count)).get("max"));
  if (exact !== undefined) lock.value.set("count", nbt.int(exact));
  else if (min !== undefined && min === max) lock.value.set("count", nbt.int(min));
  else if (min !== undefined || max !== undefined) {
    lock.value.set("count", nbt.compound({...(min !== undefined && {min: nbt.int(min)}), ...(max !== undefined && {max: nbt.int(max)})}));
  }
  // Java 1.21.2 to 1.21.4, the versions with JSON text that have `lock`, hold number lists as arrays (#1619).
  const customData = (value: NbtTag) => json && value.type === "compound" ? numberListsToArrays(value) : value;
  const components = entries(tag.value.get("components")).map(([name, value]): [string, NbtTag] => {
    const key = namespaced(name);
    if (key === "minecraft:custom_data") return [key, customData(value)];
    return [key, !json && (key === "minecraft:custom_name" || key === "minecraft:item_name") ? plainText(value) : value];
  });
  if (components.length) lock.value.set("components", nbt.compound(Object.fromEntries(components)));
  const predicates = entries(tag.value.get("predicates")).map(([name, value]): [string, NbtTag] => {
    const key = namespaced(name);
    return [key, key === "minecraft:custom_data" && value.type === "compound" ? nbt.string(compactText(customData(value), json)) : value];
  });
  if (predicates.length) lock.value.set("predicates", nbt.compound(Object.fromEntries(predicates)));
  return lock;
}

/** Predicate JSON writes flags as booleans. The conditions that can be compared have no byte numbers. */
function toJson(tag: NbtTag): unknown {
  switch (tag.type) {
    case "compound": return Object.fromEntries([...tag.value].map(([key, value]) => [key, toJson(value)]));
    case "list": return tag.value.map(toJson);
    case "byte": return tag.value !== 0;
    case "string": case "short": case "int": case "float": case "double": return tag.value;
    default: throw Error(`unsupported ${tag.type} in a lock`);
  }
}

/** The condition on the held item. Throws for a condition that cannot be compared with a Bedrock stack. */
export function lockTest(lock: NbtCompound, json: boolean, mappings?: MappingLookup): ItemTest {
  const raw = toJson(nbt.compound(Object.fromEntries([...lock.value].filter(([key]) => key !== "components")))) as Record<string, unknown>;
  const components = entries(lock.value.get("components"));
  if (components.length) raw.components = Object.fromEntries(components.map(([name, value]) =>
    [name, name === "minecraft:custom_data" ? compactText(value, json) : toJson(value)]));
  return readItemTest(raw, mappings, json ? "1.21.4" : "26.3");
}

/** Why a lock written in a command or saved in a world cannot be reproduced. */
export function lockRejection(tag: NbtTag | undefined, json: boolean, mappings?: MappingLookup): string | undefined {
  const lock = normalizeLock(tag, json);
  if (!lock) return;
  try { lockTest(lock, json, mappings); } catch (error) { return `lock condition: ${(error as Error).message}`; }
}
