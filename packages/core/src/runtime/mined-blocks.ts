// The blocks behind the criterion minecraft.mined:<block> (#1425).
import type { BlockReadMappings } from "../mappings/mappings.ts";
import { minedTools, unminedBlocks } from "./mined-tools.ts";

/**
 * Java blocks that have the same Bedrock block and states as another Java block that can be mined, so that a mined
 * block does not tell which one it was. The converter reports their criteria as unsupported. The block states lack the
 * color of a bed or a banner and the plant of a pot. A straw bed has a Bedrock block of its own.
 */
const indistinguishable = /^(?!straw_bed$)(?:\w+_bed|\w+_banner|flower_pot|potted_\w+|(?:cave|twisting|weeping)_vines(?:_plant)?|kelp(?:_plant)?)$/;

let tools: Map<string, ReadonlySet<string> | undefined> | undefined;
/** The tools with which each block counts; undefined for any item. */
function toolsByBlock(): ReadonlyMap<string, ReadonlySet<string> | undefined> {
  if (tools) return tools;
  tools = new Map();
  for (const [names, lines] of minedTools) {
    const set = names ? new Set(names.split(" ")) : undefined;
    for (const line of lines) for (const block of line.split(" ")) tools.set(block, set);
  }
  // Java never counts these in survival mode, so their criteria work with no event.
  for (const line of unminedBlocks) for (const block of line.split(" ")) tools.set(block, new Set());
  return tools;
}

/** Whether the runtime counts `minecraft.mined` for this Java block, given without a namespace, as Java does. */
export function countedWhenMined(block: string): boolean {
  return toolsByBlock().has(block) && !indistinguishable.test(block);
}

/** Whether some tool makes the criterion of this block count. */
const mineable = (block: string) => countedWhenMined(block) && toolsByBlock().get(block)?.size !== 0;

/** Whether Java counts the block when it is mined with this item. IDs have the `minecraft:` namespace. */
export function countsWithTool(block: string, item: string | undefined): boolean {
  const blocks = toolsByBlock(), id = block.replace("minecraft:", "");
  if (!blocks.has(id)) return false;
  const set = blocks.get(id);
  return !set || (item !== undefined && set.has(item.replace("minecraft:", "")));
}

type States = Record<string, string | number | boolean>;
/** Per Bedrock ID, the Java blocks that a criterion counts, each with the Bedrock states that tell it from other Java blocks, if any do. */
export type MinedBlockTable = [bedrockId: string, blocks: [javaId: string, states?: States][]][];

/** The rows of the reverse block table for the given Java blocks, or for all that can count. */
export function minedBlockTable(table: BlockReadMappings, javaIds: ReadonlySet<string> | "all"): MinedBlockTable {
  const result: MinedBlockTable = [];
  for (const [bedrockId, rows] of Object.entries(table)) {
    const wanted = (id: string) => mineable(id.replace("minecraft:", "")) && (javaIds === "all" || javaIds.has(id));
    if (new Set(rows.map(row => row[1])).size === 1) {
      if (wanted(rows[0]![1])) result.push([bedrockId, [[rows[0]![1]]]]);
      continue;
    }
    // Java states without a Bedrock counterpart, such as waterlogged, repeat a row.
    const blocks = new Map(rows.filter(row => wanted(row[1])).map(([states, id]) => [id + JSON.stringify(states), [id, states] as [string, States]]));
    if (blocks.size) result.push([bedrockId, [...blocks.values()]]);
  }
  return result;
}

/** The Java block that a criterion of the table counts for this Bedrock block. */
export function minedJavaBlock(table: ReadonlyMap<string, MinedBlockTable[number][1]>, bedrockId: string, states: () => States): string | undefined {
  const blocks = table.get(bedrockId);
  if (!blocks) return undefined;
  if (!blocks[0]![1]) return blocks[0]![0];
  const observed = states();
  return blocks.find(([, wanted]) => Object.entries(wanted!).every(([name, value]) => observed[name] === value))?.[0];
}
