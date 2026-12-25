import { upgradeBannerTooltip } from "../features/item/banner.ts";
import type { CommandIR, ParsedNode } from "./parser.ts";

/** 1.21.4 → 1.21.5: the hidden patterns of the banners that `data` and `summon` write (#1468). */
export function normalize1_21_5BannerTooltip(ir: CommandIR): CommandIR {
  const { command } = ir;
  if (!command) return ir;
  const nodes = command.name !== "data" && command.name !== "summon" ? command.nodes : command.nodes.map((node): ParsedNode => {
    if (node.value?.kind !== "nbt") return node;
    const value = upgradeBannerTooltip(node.value.value);
    return value === node.value.value ? node : { ...node, value: { ...node.value, value } };
  });
  return { ...ir, command: { ...command, nodes, ...(command.run ? { run: normalize1_21_5BannerTooltip(command.run) } : {}) } };
}
