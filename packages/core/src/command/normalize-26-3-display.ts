import { legacyDisplayBlockState } from "../features/entity/display-schema.ts";
import type { BlockDefaults } from "../java/world.ts";
import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import type { ArgumentValue, NbtPathNode } from "./arguments.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";

const namespaced = (id: string) => id.includes(":") ? id : `minecraft:${id}`;
const keyOf = (node: NbtPathNode | undefined) => node?.kind === "key" ? node.key : undefined;
const pathAt = (node: ParsedNode | undefined) => node?.value?.kind === "nbtPath" ? node.value.path : [];

/** A `block_state` merged into the one the display has. Only a merge that names the block has one result in both forms. */
function mergedBlockState(block: NbtTag | undefined): NbtTag | string | undefined {
  if (block?.type !== "compound") return block;
  return block.value.get("Name")?.type === "string" ? legacyDisplayBlockState(block)
    : "Name のない block_state の merge は、元のブロックが静的に決まらない";
}

/**
 * The whole block that Java 1.20–26.2 hold after `{Name, Properties}` replaces the old one: the states left out have
 * their defaults, and a later condition can name them (#1419).
 */
function replacedBlockState(tag: NbtTag, blockDefaults?: BlockDefaults): NbtTag {
  const block = legacyDisplayBlockState(tag);
  const id = block.type === "compound" ? block.value.get("id") : undefined;
  const defaults = id?.type === "string" ? blockDefaults?.(namespaced(id.value)) : undefined;
  if (block.type !== "compound" || !id || !defaults) return block;
  const written = block.value.get("properties");
  const properties = new Map(Object.entries(defaults).map(([key, value]): [string, NbtTag] => [key, nbt.string(value)]));
  if (written?.type === "compound") for (const [key, value] of written.value) properties.set(key, value);
  return nbt.compound({id, properties: nbt.compound(properties)});
}

/** The `block_state` of a root filter `{block_state:{…}}` in the form that matches the same displays in 26.3 (#1419). */
function filteredBlockState(block: NbtTag, blockDefaults?: BlockDefaults): NbtTag | string {
  if (block.type !== "compound") return "旧形式の block_state を compound 以外と比べる条件を変換できない";
  const name = block.value.get("Name"), properties = block.value.get("Properties");
  if (name?.type !== "string") return "Name のない block_state の条件を変換できない";
  if (properties && properties.type !== "compound" || [...block.value.keys()].some(key => key !== "Name" && key !== "Properties")) {
    return "block_state の条件に Name と Properties 以外の要素がある";
  }
  if (properties?.type === "compound" && properties.value.size) return legacyDisplayBlockState(block);
  if (!blockDefaults) return "ブロックの種類だけの block_state の条件は、状態を持つブロックかどうかがわからないと変換できない";
  // A block without states is a plain string, which no compound matches.
  return properties || blockDefaults(name.value) ? legacyDisplayBlockState(block) : name;
}

/** The path of `if|unless data entity` whose root filter may name the block. */
function normalizeFilteredPath([root, ...rest]: NbtPathNode[], blockDefaults?: BlockDefaults): NbtPathNode[] | string {
  let first = root!;
  if (first.kind === "filter" && first.filter.type === "compound") {
    const tested = first.filter.value.get("block_state");
    if (tested) {
      const block = filteredBlockState(tested, blockDefaults);
      if (typeof block === "string") return block;
      first = {...first, filter: nbt.compound(new Map([...first.filter.value, ["block_state", block]]))};
    }
  }
  if (keyOf(rest[0]) !== "block_state" || !rest[1]) return [first, ...rest];
  if (keyOf(rest[1]) !== "Properties") return "block_state の Name または旧形式の要素を指す NBT パスを変換できない";
  return [first, rest[0]!, {kind: "key", key: "properties"}, ...rest.slice(2)];
}

/** `data` on the `block_state` of a block display (#890). 26.3 holds a block without properties as a plain string. */
function normalizeData(nodes: ParsedNode[], index: number, owner: string, blockDefaults?: BlockDefaults): ArgumentValue | string | undefined {
  const node = nodes[index]!, value = node.value;
  const targetPath = owner === "data" && nodes[0]?.name === "modify" && nodes[1]?.name === "entity" ? pathAt(nodes[3]) : [];
  const replaces = keyOf(targetPath[0]) === "block_state" && targetPath.length === 1;
  if (value?.kind === "nbtPath" && nodes[index - 2]?.name === "entity") {
    const [root, field, ...rest] = value.path;
    if (root?.kind === "filter" && root.compound && (owner === "if" || owner === "unless")) {
      const path = normalizeFilteredPath(value.path, blockDefaults);
      return typeof path === "string" ? path : {...value, path};
    }
    if (root?.kind === "filter" && root.compound && root.filter.type === "compound" && root.filter.value.has("block_state")) return "旧形式の block_state を条件にした NBT パスを変換できない";
    if (keyOf(root) !== "block_state") return;
    if (keyOf(field) === "Properties") return {...value, path: [root!, {kind: "key", key: "properties"}, ...rest]};
    if (field) return "block_state の Name または旧形式の要素を指す NBT パスを変換できない";
    if (node.name === "targetPath") {
      return nodes.some(other => other.value?.kind === "nbt") || replaces && nodes.slice(4).some(other => other.name === "entity") ? undefined
        : "block_state に入れる旧形式の値が静的に決まらない";
    }
    if (replaces || owner === "if" || owner === "unless" || owner === "data" && nodes[0]?.name === "remove") return;
    return "旧形式の block_state 全体を読む値を変換できない";
  }
  if (value?.kind !== "nbt" || owner !== "data" || nodes[1]?.name !== "entity") return;
  if (replaces) {
    const block = nodes[4]?.name === "merge" ? mergedBlockState(value.value) : replacedBlockState(value.value, blockDefaults);
    if (block === undefined || typeof block === "string") return block;
    // Setting the block it already has changes nothing, so write the form the display holds.
    const held = nodes[4]?.name === "set" && block.type === "compound" && !block.value.has("properties") ? block.value.get("id")! : block;
    return {...value, value: held};
  }
  const merges = nodes[0]?.name === "merge";
  if (!merges || value.value.type !== "compound") return;
  const block = mergedBlockState(value.value.value.get("block_state"));
  return block === undefined || typeof block === "string" ? block
    : {...value, value: nbt.compound(new Map([...value.value.value, ["block_state", block]]))};
}

/** The `BlockState` of a falling block in `nbt=` (#1423). A form that has no counterpart stays, and the runtime refuses its `Name`. */
function selectorFallingBlock(pattern: NbtCompound, blockDefaults?: BlockDefaults): NbtCompound {
  const tested = pattern.value.get("BlockState"), block = tested && filteredBlockState(tested, blockDefaults);
  return !block || typeof block === "string" ? pattern : nbt.compound(new Map([...pattern.value, ["BlockState", block]]));
}

/** 26.2 → 26.3: block displays (`block_state`) and falling blocks (`BlockState`, #1212) hold `{id, properties}` instead of `{Name, Properties}`. */
export function normalize26_3DisplayBlockState(ir: CommandIR, blockDefaults?: BlockDefaults): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    const kind = nodes[0]?.value;
    if (value?.kind === "selector") return mapSelectorNbt(value, pattern => selectorFallingBlock(pattern, blockDefaults));
    if (owner !== "summon") return normalizeData(nodes, index, owner, blockDefaults);
    if (value?.kind !== "nbt" || value.value.type !== "compound"
      || kind?.kind !== "resource") return;
    const key = /^(?:minecraft:)?block_display$/.test(kind.id) ? "block_state" : /^(?:minecraft:)?falling_block$/.test(kind.id) ? "BlockState" : undefined;
    const block = key && value.value.value.get(key);
    if (!key || !block || block.type !== "compound") return;
    return {...value, value: nbt.compound(new Map([...value.value.value, [key, key === "block_state" ? replacedBlockState(block, blockDefaults) : legacyDisplayBlockState(block)]]))};
  });
}
