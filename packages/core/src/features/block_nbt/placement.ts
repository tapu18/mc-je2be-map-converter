// `setblock` of a container with `Items` (#889) or `lock` (#1031). The runtime places the block, then writes them.
import type { ItemBlocks } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import type { RewriteIRContext } from "../../command/rewrite-ir.ts";
import type { NbtCompound } from "../../nbt/nbt.ts";
import { lossWarnings, nbtItemBlocks, type Losses } from "../item/components.ts";
import { literalItemsRejection } from "./capability.ts";
import { lockRejection } from "./lock.ts";

export interface ContainerState {
  id: string;
  states: Record<string, string | number | boolean>;
  mode: "replace" | "keep" | "destroy";
  /** The blocks that `can_break` and `can_place_on` of the items name (#1059). */
  bedrockBlocks?: ItemBlocks;
}
export interface ContainerPlacement extends ContainerState { nbt: NbtCompound }

export type Compiled<T> = {placement: T; warnings: string[]} | {reason: string};

/** Java containers whose Bedrock block has an inventory component (measured on BDS 1.26.66.1, #889). */
export const containerId = /^minecraft:(?:chest|trapped_chest|barrel|hopper|dispenser|dropper|furnace|smoker|blast_furnace|brewing_stand|(?:[a-z]+_)*shulker_box|(?:waxed_)?(?:exposed_|weathered_|oxidized_)?copper_chest)$/;

export function compileContainerPlacement(command: CommandIR["command"], ctx: RewriteIRContext): Compiled<ContainerState> | undefined {
  if (command?.name !== "setblock") return;
  const [, node, modeNode] = command.nodes;
  const block = node?.value;
  if (block?.kind !== "block" || !block.nbt || !containerId.test(block.id)) return;
  const reject = (reason: string) => ({reason: `容器の配置を変換できない: ${reason}`});
  const mode = modeNode?.name ?? "replace";
  // Bedrock has no strict placement; the native rewrite says so.
  if (mode !== "replace" && mode !== "keep" && mode !== "destroy") return;
  const mapped = ctx.mappings.block(block.id, {...ctx.blockDefaults(block.id), ...block.states});
  if (mapped.status !== "mapped") return reject(`BE に対応するブロック状態がない（${mapped.status}）`);
  if (mapped.waterlogged) return reject("水没状態の配置は未対応");
  if (block.nbt.type !== "compound") return reject("容器 NBT は compound が必要");
  const fields = block.nbt.value;
  if (fields.has("LootTable") && !fields.has("Items")) return reject("LootTable の中身を生成できない");
  const json = ctx.parser.options.textFormat === "json";
  const losses: Losses = {looks: [], effects: []};
  const items = literalItemsRejection(fields.get("Items"), ctx.mappings, json, losses);
  if (items) return reject(items);
  const lock = lockRejection(fields.get("lock"), json, ctx.mappings);
  const warnings = [...fields.keys()].filter(key => key !== "Items" && (key !== "lock" || lock)).map(key => `容器 NBT の ${key} を省略した`);
  const bedrockBlocks = nbtItemBlocks(block.nbt, ctx.mappings);
  return {placement: {...mapped.target, mode, ...(bedrockBlocks && {bedrockBlocks})}, warnings: [...warnings, ...lossWarnings(losses)]};
}
