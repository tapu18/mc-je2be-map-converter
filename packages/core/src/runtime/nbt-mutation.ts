import type { NbtPathNode } from "../command/arguments.ts";
import type { NbtTag } from "../nbt/nbt.ts";
import { getNbtPath, matchesNbt } from "./nbt-path.ts";

/**
 * The host object an item compound was read from. Copies keep it, so that moving an item between containers in one
 * command also moves what the NBT projection leaves out (#889). It is never saved.
 */
const origins = new WeakMap<NbtTag, object>();
export const nbtOrigin = (tag: NbtTag): object | undefined => origins.get(tag);
export const setNbtOrigin = (tag: NbtTag, origin: object): void => { origins.set(tag, origin); };

/** A copy for storage, where an origin would be lost by a restart. */
export function copyPlainNbt(tag: NbtTag): NbtTag {
  if (tag.type === "compound") return { type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, copyPlainNbt(value)])) };
  return tag.type === "list" ? { ...tag, value: tag.value.map(copyPlainNbt) } : copyNbt(tag);
}

/** Copy a tag before inserting it into another location. */
export function copyNbt(tag: NbtTag): NbtTag {
  switch (tag.type) {
    case "compound": {
      const copy: NbtTag = { type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, copyNbt(value)])) };
      const origin = origins.get(tag);
      if (origin !== undefined) origins.set(copy, origin);
      return copy;
    }
    case "list": return { ...tag, value: tag.value.map(copyNbt) };
    case "byteArray": return { ...tag, value: tag.value.slice() };
    case "intArray": return { ...tag, value: tag.value.slice() };
    case "longArray": return { ...tag, value: tag.value.slice() };
    default: return { ...tag };
  }
}

/** Exact equality, unlike the subset matching used for path predicates. */
export function equalNbt(a: NbtTag, b: NbtTag): boolean {
  if (a.type !== b.type) return false;
  if (a.type === "compound" && b.type === "compound") {
    return a.value.size === b.value.size && [...a.value].every(([key, value]) => {
      const other = b.value.get(key);
      return other !== undefined && equalNbt(value, other);
    });
  }
  if (a.type === "list" && b.type === "list") {
    return a.value.length === b.value.length && a.value.every((value, i) => equalNbt(value, b.value[i]!));
  }
  if ((a.type === "byteArray" && b.type === "byteArray") || (a.type === "intArray" && b.type === "intArray") || (a.type === "longArray" && b.type === "longArray")) {
    return a.value.length === b.value.length && a.value.every((value, i) => value === b.value[i]);
  }
  return a.value === b.value;
}

type Slot = { get(): NbtTag; set(value: NbtTag): void; remove(): void; created?: boolean };

/** What Java puts at a missing key or in an empty list for the next path node to continue from. */
function container(next: NbtPathNode | undefined, last: NbtTag): NbtTag {
  if (!next) return copyNbt(last);
  if (next.kind === "filter" && next.compound) return copyNbt(next.filter);
  return next.kind === "key" ? { type: "compound", value: new Map() } : { type: "list", elementType: "end", value: [] };
}

function append(list: Extract<NbtTag, {type: "list"}>, value: NbtTag): boolean {
  if (list.value.length && list.elementType !== value.type) return false;
  list.elementType = value.type;
  list.value.push(value);
  return true;
}

/** `create` returns what a missing key or an empty list receives. An unmatched `[{…}]` then appends its own pattern, as in Java. */
function slots(slot: Slot, node: NbtPathNode, create?: () => NbtTag): Slot[] {
  const parent = slot.get();
  if (node.kind === "filter" && node.compound) return matchesNbt(parent, node.filter) ? [slot] : [];
  if (node.kind === "key" && parent.type === "compound") {
    const created = !parent.value.has(node.key);
    if (created) {
      if (!create) return [];
      parent.value.set(node.key, create());
    }
    return [{ created, get: () => parent.value.get(node.key)!, set: value => { parent.value.set(node.key, value); }, remove: () => { parent.value.delete(node.key); } }];
  }
  if (parent.type !== "list") return [];
  let indices: number[] = [];
  if (node.kind === "index") {
    const index = node.index < 0 ? parent.value.length + node.index : node.index;
    if (index >= 0 && index < parent.value.length) indices = [index];
  } else if (node.kind === "all") {
    if (create && !parent.value.length) append(parent, create());
    indices = parent.value.map((_, i) => i);
  } else if (node.kind === "filter") {
    const { filter } = node;
    const matches = () => parent.value.flatMap((value, i) => matchesNbt(value, filter) ? [i] : []);
    indices = matches();
    if (create && !indices.length && append(parent, copyNbt(filter))) indices = [parent.value.length - 1];
  }
  return indices.map(index => ({
    get: () => parent.value[index]!,
    set: value => { if (value.type === parent.elementType) parent.value[index] = value; },
    remove: () => { parent.value.splice(index, 1); },
  }));
}

const rootSlot = (root: NbtTag): Slot => ({ get: () => root, set: () => {}, remove: () => {} });

/** Java's `getOrCreate`: the tags a path selects, creating what is missing along the way. `last` fills a missing final node. */
export function ensureNbtPath(root: NbtTag, path: readonly NbtPathNode[], last: NbtTag): NbtTag[] {
  let targets = [rootSlot(root)];
  for (const [i, node] of path.entries()) targets = targets.flatMap(slot => slots(slot, node, () => container(path[i + 1], last)));
  return targets.map(slot => slot.get());
}

/** Assign to existing matches, creating missing compound keys along the way. */
export function setNbtPath(root: NbtTag, path: readonly NbtPathNode[], value: NbtTag): number {
  if (!path.length) return 0;
  let parents = [rootSlot(root)];
  for (let i = 0; i < path.length - 1; i++) parents = parents.flatMap(slot => slots(slot, path[i]!, () => container(path[i + 1], value)));
  const last = path[path.length - 1]!;
  let count = 0;
  for (const parent of parents) {
    const list = parent.get();
    if (last.kind === "all" && list.type === "list" && !list.value.length) {
      if (append(list, copyNbt(value))) count++;
      continue;
    }
    // An unmatched `[{…}]` as the final node assigns nothing.
    for (const target of slots(parent, last, last.kind === "key" ? () => copyNbt(value) : undefined)) {
      const before = target.get();
      if (target.created) count++;
      else if (!equalNbt(before, value)) {
        target.set(copyNbt(value));
        if (target.get() !== before) count++;
      }
    }
  }
  return count;
}

/** Delete matches from right to left so list indices remain valid. */
export function removeNbtPath(root: NbtTag, path: readonly NbtPathNode[]): number {
  if (!path.length) return 0;
  let parents = [rootSlot(root)];
  for (const node of path.slice(0, -1)) parents = parents.flatMap(slot => slots(slot, node));
  const targets = parents.flatMap(slot => slots(slot, path[path.length - 1]!));
  for (const target of targets.reverse()) target.remove();
  return targets.length;
}

/** Insert copied values into each existing list selected by a path. */
export function insertNbtPath(root: NbtTag, path: readonly NbtPathNode[], index: number, values: readonly NbtTag[]): number {
  let count = 0;
  for (const target of getNbtPath(root, path)) {
    if (target.type !== "list") continue;
    let position = index < 0 ? target.value.length + index + 1 : index;
    if (position < 0 || position > target.value.length) continue;
    let changed = false;
    for (const value of values) {
      if (target.value.length && target.elementType !== value.type) continue;
      target.elementType = value.type;
      target.value.splice(position++, 0, copyNbt(value));
      changed = true;
    }
    if (changed) count++;
  }
  return count;
}

/** Recursively merge a compound, returning whether any value changed. */
export function mergeNbt(target: Extract<NbtTag, {type: "compound"}>, source: Extract<NbtTag, {type: "compound"}>): boolean {
  let changed = false;
  for (const [key, value] of source.value) {
    const old = target.value.get(key);
    if (old?.type === "compound" && value.type === "compound") {
      if (mergeNbt(old, value)) changed = true;
    } else if (!old || !equalNbt(old, value)) {
      target.value.set(key, copyNbt(value));
      changed = true;
    }
  }
  return changed;
}
