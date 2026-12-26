import type { NbtPathNode } from "../command/arguments.ts";
import { unwrapListElement, type NbtTag } from "../nbt/nbt.ts";
import { arrayElements, getNbtPath, isNbtArray, matchesNbt, type NbtArray } from "./nbt-path.ts";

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

/**
 * Java 1.21.5+ lists hold any types, saved as compounds where a value of another type is `{"": value}`. Off by default,
 * because older versions refuse such a value; then nothing changes (#1533, scenarios/datapack/storage-mixed-lists).
 */
export interface ListOptions { mixed?: boolean }
const wrapped = (tag: NbtTag): NbtTag => tag.type === "compound" ? tag : { type: "compound", value: new Map([["", tag]]) };

/** A copy in which lists of bytes, ints or longs are arrays, at any depth, as items of Java 1.20.5 to 1.21.4 hold them (#1619). */
export function numberListsToArrays(tag: NbtTag): NbtTag {
  if (tag.type === "compound") return { type: "compound", value: new Map([...tag.value].map(([key, value]) => [key, numberListsToArrays(value)])) };
  if (tag.type !== "list" || !tag.value.length) return copyNbt(tag);
  const { value } = tag, numbers = () => value.map(element => element.value as number);
  switch (tag.elementType) {
    case "byte": return { type: "byteArray", value: Int8Array.from(numbers()) };
    case "int": return { type: "intArray", value: Int32Array.from(numbers()) };
    case "long": return { type: "longArray", value: BigInt64Array.from(value.map(element => element.value as bigint)) };
  }
  const elements = value.map(numberListsToArrays), type = elements[0]!.type;
  // An empty list stays a list, so it no longer has the type of the arrays beside it.
  return elements.every(element => element.type === type) ? { type: "list", elementType: type, value: elements }
    : { type: "list", elementType: "compound", value: elements.map(wrapped) };
}

/** Make the list accept `value` and return what to store, or undefined when its type does not fit. */
function fitElement(list: Extract<NbtTag, {type: "list"}>, value: NbtTag, mixed = false): NbtTag | undefined {
  if (!list.value.length || list.elementType === value.type) {
    list.elementType = value.type;
    return value;
  }
  if (!mixed) return;
  list.value = list.value.map(wrapped);
  list.elementType = "compound";
  return wrapped(value);
}

/** Unwrap a list whose elements have come to share one type, so that equal lists have equal representations. */
function settle(list: Extract<NbtTag, {type: "list"}>): void {
  if (list.elementType !== "compound" || !list.value.length) return;
  const type = unwrapListElement(list.value[0]!).type;
  if (type === "compound" || !list.value.every(element => unwrapListElement(element).type === type)) return;
  list.value = list.value.map(unwrapListElement);
  list.elementType = type;
}

const clamp = (value: number, limit: number): number => Number.isNaN(value) ? 0 : Math.min(Math.max(value, -limit), limit - 1);
const LONG_LIMIT = 2n ** 63n;
/** Java's `intValue`: floors and saturates fractions, wraps longs. The typed arrays wrap the result to a byte. */
function toInt({type, value}: NbtTag): number | undefined {
  if (typeof value === "bigint") return Number(BigInt.asIntN(32, value));
  if (typeof value !== "number") return;
  return type === "float" || type === "double" ? clamp(Math.floor(value), 2 ** 31) : value;
}
/** Java's `longValue`, which floors a double but truncates a float. */
function toLong({type, value}: NbtTag): bigint | undefined {
  if (typeof value === "bigint") return value;
  if (typeof value !== "number") return;
  const whole = type === "float" ? Math.trunc(value) : Math.floor(value);
  if (Number.isNaN(whole)) return 0n;
  if (whole >= 2 ** 63) return LONG_LIMIT - 1n;
  return whole <= -(2 ** 63) ? -LONG_LIMIT : BigInt(whole);
}
/** Replace `count` elements of a numeric array at `index` with numbers converted to its type. False when `values` holds another type. */
function spliceArray(array: NbtArray, index: number, count: number, values: readonly NbtTag[]): boolean {
  if (array.type === "longArray") {
    const added = values.map(toLong).filter(value => value !== undefined);
    if (added.length !== values.length) return false;
    const next = [...array.value];
    next.splice(index, count, ...added);
    array.value = BigInt64Array.from(next);
    return true;
  }
  const added = values.map(toInt).filter(value => value !== undefined);
  if (added.length !== values.length) return false;
  const next = [...array.value];
  next.splice(index, count, ...added);
  if (array.type === "byteArray") array.value = Int8Array.from(next);
  else array.value = Int32Array.from(next);
  return true;
}
/**
 * Java's `[]` assignment on a numeric array. It compares before converting, so `1b` counts as a change of an int `1`, and
 * it clears the array first, so a value that is no number leaves it empty. An empty array always counts as changed.
 */
function fillArray(array: NbtArray, value: NbtTag): number {
  const size = array.value.length;
  if (!size) {
    spliceArray(array, 0, 0, [value]);
    return 1;
  }
  const changed = arrayElements(array).filter(element => !equalNbt(element, value)).length;
  if (!changed || spliceArray(array, 0, size, Array<NbtTag>(size).fill(value))) return changed;
  spliceArray(array, 0, size, []);
  return 0;
}

/** `set` returns whether the value fits. */
type Slot = { get(): NbtTag; set(value: NbtTag): boolean; remove(): void; created?: boolean };

/** `{…}` after a key or at the start of a path, unlike the element filter `[{…}]`. */
const isCompoundFilter = (node: NbtPathNode): boolean => node.kind === "filter" && node.compound === true;

/** What Java puts at a missing key or in an empty list for the next path node to continue from. */
function container(next: NbtPathNode | undefined, last: NbtTag): NbtTag {
  if (!next) return copyNbt(last);
  if (next.kind === "filter" && next.compound) return copyNbt(next.filter);
  return next.kind === "key" ? { type: "compound", value: new Map() } : { type: "list", elementType: "end", value: [] };
}

function append(list: Extract<NbtTag, {type: "list"}>, value: NbtTag, mixed?: boolean): boolean {
  const element = fitElement(list, value, mixed);
  if (element) list.value.push(element);
  return element !== undefined;
}

/** `create` returns what a missing key or an empty list receives. An unmatched `[{…}]` then appends its own pattern, as in Java. */
function slots(slot: Slot, node: NbtPathNode, create?: () => NbtTag, mixed?: boolean): Slot[] {
  const parent = slot.get();
  if (node.kind === "filter" && node.compound) return matchesNbt(parent, node.filter, node.looseLists) ? [slot] : [];
  if (node.kind === "key" && parent.type === "compound") {
    const created = !parent.value.has(node.key);
    if (created) {
      if (!create) return [];
      parent.value.set(node.key, create());
    }
    return [{ created, get: () => parent.value.get(node.key)!, set: value => { parent.value.set(node.key, value); return true; }, remove: () => { parent.value.delete(node.key); } }];
  }
  if (isNbtArray(parent)) {
    if (node.kind === "all" && create && !parent.value.length) spliceArray(parent, 0, 0, [create()]);
    const elements = arrayElements(parent);
    const index = node.kind !== "index" ? 0 : node.index < 0 ? elements.length + node.index : node.index;
    const selected = node.kind === "all" ? [...elements.keys()] : node.kind === "index" && elements[index] ? [index] : [];
    return selected.map(i => ({
      get: () => arrayElements(parent)[i]!,
      set: value => spliceArray(parent, i, 1, [value]),
      remove: () => { spliceArray(parent, i, 1, []); },
    }));
  }
  if (parent.type !== "list") return [];
  let indices: number[] = [];
  if (node.kind === "index") {
    const index = node.index < 0 ? parent.value.length + node.index : node.index;
    if (index >= 0 && index < parent.value.length) indices = [index];
  } else if (node.kind === "all") {
    if (create && !parent.value.length) append(parent, create(), mixed);
    indices = parent.value.map((_, i) => i);
  } else if (node.kind === "filter") {
    const { filter, looseLists } = node;
    const matches = () => parent.value.flatMap((value, i) => matchesNbt(unwrapListElement(value), filter, looseLists) ? [i] : []);
    indices = matches();
    if (create && !indices.length && append(parent, copyNbt(filter), mixed)) indices = [parent.value.length - 1];
  }
  return indices.map(index => ({
    get: () => unwrapListElement(parent.value[index]!),
    set: value => {
      const element = fitElement(parent, value, mixed);
      if (!element) return false;
      parent.value[index] = element;
      settle(parent);
      return true;
    },
    remove: () => { parent.value.splice(index, 1); settle(parent); },
  }));
}

const rootSlot = (root: NbtTag): Slot => ({ get: () => root, set: () => false, remove: () => {} });

/** Java's `getOrCreate`: the tags a path selects, creating what is missing along the way. `last` fills a missing final node. */
export function ensureNbtPath(root: NbtTag, path: readonly NbtPathNode[], last: NbtTag, {mixed}: ListOptions = {}): NbtTag[] {
  let targets = [rootSlot(root)];
  for (const [i, node] of path.entries()) targets = targets.flatMap(slot => slots(slot, node, () => container(path[i + 1], last), mixed));
  return targets.map(slot => slot.get());
}

/** Assign to existing matches, creating missing compound keys along the way. */
export function setNbtPath(root: NbtTag, path: readonly NbtPathNode[], value: NbtTag, {mixed}: ListOptions = {}): number {
  if (!path.length) return 0;
  let parents = [rootSlot(root)];
  const last = path[path.length - 1]!;
  for (let i = 0; i < path.length - 1; i++) {
    // `key{…}` is one node in Java: as the final one it only replaces an existing match, so its key is not created.
    const create = i === path.length - 2 && isCompoundFilter(last) ? undefined : () => container(path[i + 1], value);
    parents = parents.flatMap(slot => slots(slot, path[i]!, create, mixed));
  }
  let count = 0;
  for (const parent of parents) {
    const list = parent.get();
    if (last.kind === "all" && list.type === "list") {
      // Java refills the whole list, so every version accepts a value of another type here.
      const changed = list.value.length ? list.value.filter(element => !equalNbt(unwrapListElement(element), value)).length : 1;
      if (changed) {
        list.value = Array.from({length: list.value.length || 1}, () => copyNbt(value));
        list.elementType = value.type;
      }
      count += changed;
      continue;
    }
    // `[{…}]` also adds the value to an empty list, whether or not it matches.
    if (last.kind === "filter" && !last.compound && list.type === "list" && !list.value.length) {
      if (append(list, copyNbt(value), mixed)) count++;
      continue;
    }
    if (last.kind === "all" && isNbtArray(list)) {
      count += fillArray(list, value);
      continue;
    }
    // In a list with elements, an unmatched `[{…}]` as the final node assigns nothing.
    for (const target of slots(parent, last, last.kind === "key" ? () => copyNbt(value) : undefined, mixed)) {
      if (target.created || (!equalNbt(target.get(), value) && target.set(copyNbt(value)))) count++;
    }
  }
  return count;
}

/** Delete matches from right to left so list indices remain valid. */
export function removeNbtPath(root: NbtTag, path: readonly NbtPathNode[]): number {
  // A lone `{…}` selects the root, which cannot be removed.
  if (!path.length || (path.length === 1 && isCompoundFilter(path[0]!))) return 0;
  let parents = [rootSlot(root)];
  for (const node of path.slice(0, -1)) parents = parents.flatMap(slot => slots(slot, node));
  const targets = parents.flatMap(slot => slots(slot, path[path.length - 1]!));
  for (const target of targets.reverse()) target.remove();
  return targets.length;
}

/**
 * Insert copied values into each existing list or numeric array selected by a path. As in Java, a target that is neither
 * or that the index does not reach fails the whole command (0), keeping what earlier targets received (#1536).
 */
export function insertNbtPath(root: NbtTag, path: readonly NbtPathNode[], index: number, values: readonly NbtTag[], {mixed}: ListOptions = {}): number {
  let count = 0;
  for (const target of getNbtPath(root, path)) {
    if (target.type !== "list" && !isNbtArray(target)) return 0;
    let position = index < 0 ? target.value.length + index + 1 : index;
    if (position < 0 || position > target.value.length) return 0;
    let changed = false;
    for (const value of values) {
      if (target.type !== "list") {
        if (!spliceArray(target, position, 0, [value])) continue;
        position++;
        changed = true;
        continue;
      }
      const element = fitElement(target, copyNbt(value), mixed);
      if (!element) continue;
      target.value.splice(position++, 0, element);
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
