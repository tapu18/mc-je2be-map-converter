import type { CommandIR, ParsedNode } from "./parser.ts";

/** 1.21.1 → 1.21.2 の advancement / recipe / experience 引数と、属性 ID の接頭辞（generic. など）の廃止。 */
export function normalize1_21_2Arguments(ir: CommandIR): CommandIR {
  const command = ir.command;
  if (!command) return ir;
  const nodes = command.nodes.map((node): ParsedNode => {
    if (node.kind !== "argument") return node;
    if (command.name === "attribute" && node.name === "attribute" && node.value?.kind === "resource") {
      const id = node.value.id.replace(/^minecraft:(?:generic|player|zombie)\./, "minecraft:");
      return id === node.value.id ? node : { ...node, value: { ...node.value, id } };
    }
    if ((command.name === "experience" || command.name === "xp") && node.name === "targets") return { ...node, name: "target" };
    if ((command.name === "advancement" && node.name === "advancement" || command.name === "recipe" && node.name === "recipe") && node.parser === "minecraft:resource_location") {
      return { ...node, parser: "minecraft:resource_key" };
    }
    return node;
  });
  return { ...ir, command: { ...command, nodes, ...(command.run ? { run: normalize1_21_2Arguments(command.run) } : {}) } };
}
