import type { NbtPathNode } from "../../command/arguments.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

// `Count` of Java 1.20.4 and earlier, a byte that 1.20.5 replaced with the int `count` (#1524). The runtime holds `count`.

/** Whether the path ends at a count that its author wrote as `Count`. */
export const endsAtLegacyCount = (path: readonly NbtPathNode[]): boolean => {
  const last = path.at(-1);
  return last?.kind === "key" && last.legacyCount === true;
};

/** What such a path reads. */
const readLegacyCount = (tag: NbtTag): NbtTag => tag.type === "int" ? nbt.byte((tag.value << 24) >> 24) : tag;

/** Give values read at `path` the type that Java 1.20.4 has there. */
export const readCounts = (path: readonly NbtPathNode[], values: NbtTag[]): NbtTag[] => endsAtLegacyCount(path) ? values.map(readLegacyCount) : values;

/** The matches of a path in a block entity's NBT. */
export const readBlockPath = (root: NbtCompound, path: readonly NbtPathNode[]): NbtTag[] => readCounts(path, getNbtPath(root, path));

/**
 * The value to put at `count` for one written at `Count`. Java compares it with a byte to tell whether anything changed, so a
 * byte becomes an int, and an int becomes a long, which never equals the int that is there.
 */
export function writtenLegacyCount(tag: NbtTag): NbtTag {
  if (tag.type === "byte") return nbt.int(tag.value);
  return tag.type === "int" ? {type: "long", value: BigInt(tag.value)} : tag;
}

/** Load the count of an edited stack as Java 1.20.4 does: cut to a byte, 0 without a number. False for a stack without items. */
export function settleLegacyCount(stack: NbtCompound): boolean {
  const value = stack.value.get("count")?.value;
  const count = typeof value === "bigint" ? Number(BigInt.asIntN(8, value))
    : typeof value === "number" ? (Math.floor(value) << 24) >> 24 : 0;
  stack.value.set("count", nbt.int(count));
  return count > 0;
}
