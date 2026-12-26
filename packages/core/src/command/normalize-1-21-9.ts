import { nbt, type NbtCompound, type NbtTag } from "../nbt/nbt.ts";
import { mapSelectorNbt, normalizeArguments } from "./normalize-arguments.ts";
import type { CommandNormalization } from "./normalize-command.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";
import { renamedAt } from "./renamed-ids.ts";

/** 1.21.8 → 1.21.9: スポーンの yaw を保ち、明示した角度に絶対 pitch 0 を加える。 */
export function normalize1_21_9SpawnRotation(ir: CommandIR): CommandIR {
  const command = ir.command;
  if (!command) return ir;
  const nodes = command.name === "setworldspawn" || command.name === "spawnpoint"
    ? command.nodes.map((node): ParsedNode => {
      if (node.kind !== "argument" || node.name !== "angle" || node.parser !== "minecraft:angle" || node.value?.kind !== "coordinates") return node;
      return {
        ...node, name: "rotation", parser: "minecraft:rotation",
        value: { kind: "coordinates", coordinates: [...node.value.coordinates, { kind: "absolute", value: 0 }] },
      };
    })
    : command.nodes;
  return { ...ir, command: { ...command, nodes, ...(command.run ? { run: normalize1_21_9SpawnRotation(command.run) } : {}) } };
}

/** The ID since Java 1.21.9 of a block or item that an earlier release names. */
export const renamed1_21_9Chain = (id: string): string => renamedAt(id, "1.21.9");

/**
 * 1.21.8 → 1.21.9: ブロックとアイテムの `chain` が `iron_chain` に改名された。ブロックの状態の構成は同じ
 * （各版の blocks.json と registries.json、#1379、#1401）。
 */
export function normalize1_21_9Chain(ir: CommandIR): CommandIR {
  const rename = (node: ParsedNode): ParsedNode => {
    const { value } = node;
    if (value?.kind !== "block" && value?.kind !== "item" && value?.kind !== "itemPredicate" || value.tag) return node;
    const id = renamed1_21_9Chain(value.id);
    return id === value.id ? node : { ...node, value: { ...value, id } };
  };
  const { command } = ir;
  return {
    ...ir,
    context: ir.context.map(step => ({ ...step, nodes: step.nodes.map(rename) })),
    ...(command && { command: { ...command, nodes: command.nodes.map(rename), ...(command.run ? { run: normalize1_21_9Chain(command.run) } : {}) } }),
  };
}

/** Keys of entity NBT that hold a block as `{Name, Properties}` and that the conversion reads: falling blocks and block displays. */
const blockStateKeys = ["BlockState", "block_state"];

/** The older `{Name, Properties}` of a block with the ID since 1.21.9. Java writes the namespace, so a condition without it matches nothing. */
export function renamed1_21_9BlockState(tag: NbtTag, written = true): NbtTag {
  const name = tag.type === "compound" ? tag.value.get("Name") : undefined;
  if (tag.type !== "compound" || name?.type !== "string") return tag;
  const id = renamed1_21_9Chain(written && name.value === "chain" ? "minecraft:chain" : name.value);
  return id === name.value ? tag : nbt.compound(new Map([...tag.value, ["Name", nbt.string(id)]]));
}

function renameEntityBlocks(entity: NbtCompound, written: boolean): NbtCompound {
  let result = entity;
  for (const key of blockStateKeys) {
    const block = entity.value.get(key), renamed = block && renamed1_21_9BlockState(block, written);
    if (renamed && renamed !== block) result = nbt.compound(new Map([...result.value, [key, renamed]]));
  }
  return result;
}

/** 1.21.8 → 1.21.9: `chain` in the entity NBT that commands write (`summon`, `data`) and compare (`nbt=`, `if data`) (#1545). */
export function normalize1_21_9NbtChain(ir: CommandIR): CommandNormalization {
  return normalizeArguments(ir, (nodes, index, owner) => {
    const value = nodes[index]?.value;
    if (value?.kind === "selector") return mapSelectorNbt(value, pattern => renameEntityBlocks(pattern, false));
    if (value?.kind === "nbtPath" && nodes[index - 2]?.name === "entity") {
      const [root, ...rest] = value.path;
      if (root?.kind !== "filter" || !root.compound || root.filter.type !== "compound") return;
      const filter = renameEntityBlocks(root.filter, false);
      return filter === root.filter ? undefined : { ...value, path: [{ ...root, filter }, ...rest] };
    }
    if (value?.kind !== "nbt" || value.value.type !== "compound") return;
    if (owner !== "summon" && !(owner === "data" && nodes[1]?.name === "entity")) return;
    const path = owner === "data" && nodes[0]?.name === "modify" && nodes[3]?.value?.kind === "nbtPath" ? nodes[3].value.path : [];
    const [field] = path;
    const renamed = !path.length ? renameEntityBlocks(value.value, true)
      : path.length === 1 && field?.kind === "key" && blockStateKeys.includes(field.key) ? renamed1_21_9BlockState(value.value) : value.value;
    return renamed === value.value ? undefined : { ...value, value: renamed };
  });
}
