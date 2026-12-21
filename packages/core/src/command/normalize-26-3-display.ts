import { legacyDisplayBlockState } from "../features/entity/display-schema.ts";
import { nbt, type NbtTag } from "../nbt/nbt.ts";
import type { ArgumentValue, NbtPathNode } from "./arguments.ts";
import { normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";

const keyOf = (node: NbtPathNode | undefined) => node?.kind === "key" ? node.key : undefined;
const pathAt = (node: ParsedNode | undefined) => node?.value?.kind === "nbtPath" ? node.value.path : [];

/** A `block_state` merged into the one the display has. Only a merge that names the block has one result in both forms. */
function mergedBlockState(block: NbtTag | undefined): NbtTag | string | undefined {
  if (block?.type !== "compound") return block;
  return block.value.get("Name")?.type === "string" ? legacyDisplayBlockState(block)
    : "Name のない block_state の merge は、元のブロックが静的に決まらない";
}

/** `data` on the `block_state` of a block display (#890). 26.3 holds a block without properties as a plain string. */
function normalizeData(nodes: ParsedNode[], index: number, owner: string): ArgumentValue | string | undefined {
  const node = nodes[index]!, value = node.value;
  const targetPath = owner === "data" && nodes[0]?.name === "modify" && nodes[1]?.name === "entity" ? pathAt(nodes[3]) : [];
  const replaces = keyOf(targetPath[0]) === "block_state" && targetPath.length === 1;
  if (value?.kind === "nbtPath" && nodes[index - 2]?.name === "entity") {
    const [root, field, ...rest] = value.path;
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
    const block = nodes[4]?.name === "merge" ? mergedBlockState(value.value) : legacyDisplayBlockState(value.value);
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

/** 26.2 → 26.3: block displays (`block_state`) and falling blocks (`BlockState`, #1212) hold `{id, properties}` instead of `{Name, Properties}`. */
export function normalize26_3DisplayBlockState(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    const kind = nodes[0]?.value;
    if (owner !== "summon") return normalizeData(nodes, index, owner);
    if (value?.kind !== "nbt" || value.value.type !== "compound"
      || kind?.kind !== "resource") return;
    const key = /^(?:minecraft:)?block_display$/.test(kind.id) ? "block_state" : /^(?:minecraft:)?falling_block$/.test(kind.id) ? "BlockState" : undefined;
    const block = key && value.value.value.get(key);
    if (!key || !block || block.type !== "compound") return;
    return {...value, value: nbt.compound(new Map([...value.value.value, [key, legacyDisplayBlockState(block)]]))};
  });
}
