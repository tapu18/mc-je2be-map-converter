import type { CommandIR, ParsedNode } from "./parser.ts";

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
export const renamed1_21_9Chain = (id: string): string => id === "minecraft:chain" ? "minecraft:iron_chain" : id;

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
