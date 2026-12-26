import type { NbtPathNode } from "../command/arguments.ts";
import { unwrapListElement, type NbtTag } from "../nbt/nbt.ts";

/**
 * Java compound predicates match a subset recursively. One element of the value may match several of the pattern, but a
 * pattern list longer than the value does not match. `looseLists` drops that limit, for conditions of old versions (#1480).
 * Elements of a mixed list compare as the values they wrap (#1533).
 */
export function matchesNbt(value: NbtTag, pattern: NbtTag, looseLists = false): boolean {
  if (value.type !== pattern.type) return false;
  if (pattern.type === "compound" && value.type === "compound") {
    return [...pattern.value].every(([key, tag]) => {
      const child = value.value.get(key);
      return child !== undefined && matchesNbt(child, tag, looseLists);
    });
  }
  if (pattern.type === "list" && value.type === "list") {
    if (pattern.value.length === 0) return value.value.length === 0;
    if (!looseLists && pattern.value.length > value.value.length) return false;
    return pattern.value.every(p => {
      const wanted = unwrapListElement(p);
      return value.value.some(v => matchesNbt(unwrapListElement(v), wanted, looseLists));
    });
  }
  if (pattern.type === "byteArray" || pattern.type === "intArray" || pattern.type === "longArray") {
    const a = value.value as Int8Array | Int32Array | BigInt64Array;
    return pattern.value.length === a.length && pattern.value.every((v, i) => v === a[i]);
  }
  return value.value === pattern.value;
}

export type NbtArray = Extract<NbtTag, {type: "byteArray" | "intArray" | "longArray"}>;
export const isNbtArray = (tag: NbtTag): tag is NbtArray => tag.type === "byteArray" || tag.type === "intArray" || tag.type === "longArray";
/** The elements of a numeric array as tags. Paths treat them like list elements (e.g. UUID[0]), but changing one does not change the array. */
export function arrayElements(tag: NbtArray): NbtTag[] {
  if (tag.type === "longArray") return Array.from(tag.value, value => ({type: "long", value}));
  const type = tag.type === "byteArray" ? "byte" : "int";
  return Array.from(tag.value, value => ({type, value}));
}

/** Resolve all existing values in a parsed NBT path, preserving list order. */
export function getNbtPath(root: NbtTag, path: readonly NbtPathNode[]): NbtTag[] {
  let current = [root];
  for (const node of path) {
    const next: NbtTag[] = [];
    for (const tag of current) {
      if (node.kind === "key" && tag.type === "compound") {
        const child = tag.value.get(node.key);
        if (child !== undefined) next.push(child);
      } else if (node.kind === "index" && tag.type === "list") {
        const child = tag.value.at(node.index);
        if (child !== undefined) next.push(unwrapListElement(child));
      } else if (node.kind === "index" && isNbtArray(tag)) {
        const child = tag.value.at(node.index);
        if (typeof child === "bigint") next.push({type: "long", value: child});
        else if (child !== undefined) next.push({type: tag.type === "byteArray" ? "byte" : "int", value: child});
      } else if (node.kind === "all" && tag.type === "list") next.push(...tag.value.map(unwrapListElement));
      else if (node.kind === "all" && isNbtArray(tag)) next.push(...arrayElements(tag));
      else if (node.kind === "filter") {
        if (node.compound) { if (matchesNbt(tag, node.filter, node.looseLists)) next.push(tag); }
        else if (tag.type === "list") next.push(...tag.value.map(unwrapListElement).filter(child => matchesNbt(child, node.filter, node.looseLists)));
      }
    }
    current = next;
  }
  return current;
}
