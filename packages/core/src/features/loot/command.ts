import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, resolvePosition, selectRuntimeEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { blockPosition } from "../../runtime/world.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { blockNbtForm } from "../block_nbt/capability.ts";
import { missingLootTable, rollLoot } from "./evaluate.ts";

type Plan = {table: string} & ({kind: "give" | "insert" | "spawn"; target: ParsedNode}
  | {kind: "replace"; block: boolean; target: ParsedNode; slot: number; count?: number});

const fail = (error: string): Extract<ExecutionResult, {success: false}> => ({success: false, error});
/** Java's slot numbers: `replace` fills consecutive numbers from the named slot (measured on Java 26.3, #894). */
const firstSlots: Record<string, [first: number, size: number]> = {container: [0, 54], hotbar: [0, 9], inventory: [9, 27]};
const namedSlots: Record<string, number> = {
  contents: 0, weapon: 98, "weapon.mainhand": 98, "weapon.offhand": 99, "armor.feet": 100, "armor.legs": 101, "armor.chest": 102, "armor.head": 103,
};
function slotNumber(name: string): number | undefined {
  if (Object.hasOwn(namedSlots, name)) return namedSlots[name];
  const [, group = "", index] = /^([a-z]+)\.(\d+)$/.exec(name) ?? [];
  const range = Object.hasOwn(firstSlots, group) ? firstSlots[group] : undefined;
  return range && Number(index) < range[1] ? range[0] + Number(index) : undefined;
}

function plan(ir: CommandIR): Plan | string | undefined {
  if (ir.command?.name !== "loot") return;
  const nodes = ir.command.nodes, output = nodes[0]?.name;
  const at = nodes.findIndex((node, index) => index > 1 && node.kind === "literal" && ["loot", "fish", "kill", "mine"].includes(node.name));
  const source = nodes[at]?.name, table = nodes[at + 1]?.value;
  if (source !== "loot") return `loot の入力 ${source ?? "（不明）"} は未対応`;
  if (table?.kind !== "resource") return "コマンドに直接書いたルートテーブルは未対応";
  if (output === "replace") {
    const [, kind, target, slot, count] = nodes, block = kind?.name === "block";
    const number = slot?.value?.kind === "word" ? slotNumber(slot.value.value) : undefined;
    if (number === undefined) return "loot replace の配置先スロットが未対応";
    if (!target || !block && !entityTarget(target.value)) return "loot の対象が未対応";
    return {kind: "replace", table: table.id, block, target, slot: number, ...(count?.value?.kind === "number" && {count: count.value.value})};
  }
  const target = nodes[1];
  if (output !== "give" && output !== "insert" && output !== "spawn" || !target || output === "give" && !entityTarget(target.value)) return "loot の対象が未対応";
  return {kind: output, table: table.id, target};
}

/** Why the runtime cannot run a `loot` line. With `tables`, also when the table it or `data … LootTable` uses is not in the data packs. */
export function lootCommandRejection(ir: CommandIR, tables?: {has(id: string): boolean}): string | undefined {
  const result = plan(ir);
  if (typeof result === "string") return result;
  const table = lootCommandTable(ir);
  return table === undefined || !tables || tables.has(table) ? undefined : missingLootTable(table);
}

/** The table that a supported `loot` or `data modify block … LootTable` (#1032) line evaluates. */
export function lootCommandTable(ir: CommandIR): string | undefined {
  const result = plan(ir);
  if (result) return typeof result === "string" ? undefined : result.table;
  const form = blockNbtForm(ir);
  return form?.status === "runtime" && form.kind === "loot" ? form.table : undefined;
}

export const lootRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const result = plan(input.ir), extras = {warnings: [], requiredContext: []};
    return result && typeof result !== "string" ? {status: "runtime", reason: "ルートテーブルの評価と Script API のアイテム操作", ...extras}
      : {status: "unsupported", reason: result ?? "loot の対象外", ...extras};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const operation = plan(ir), host = state.host?.itemCommand;
    if (!operation || typeof operation === "string" || !host) return fail("unsupported loot command or host");
    const {target} = operation;
    let entities: string[] = [];
    if (operation.kind === "give" || operation.kind === "replace" && !operation.block) {
      const selected = selectRuntimeEntities(state, context, entityTarget(target.value)!, operation.kind === "give");
      if (!Array.isArray(selected)) return selected;
      if (!selected.length) return fail(operation.kind === "give" ? "no player was found" : "no entity was found");
      entities = selected.map(entity => entity.id);
    }
    const stacks = rollLoot(state, operation.table, context);
    if (typeof stacks === "string") return fail("unsupported: " + stacks);
    const {dimension} = context, block = () => ({dimension, position: blockPosition(target, ir.source, context, state.host)});
    switch (operation.kind) {
      case "give": return host({kind: "lootGive", players: entities, stacks});
      case "insert": return host({kind: "lootInsert", ...block(), stacks});
      case "spawn": return host({kind: "lootSpawn", dimension, position: resolvePosition(target, ir.source, context, state.host), stacks});
      case "replace": return host({kind: "lootReplace", to: operation.block ? block() : {entities}, slot: operation.slot,
        ...(operation.count !== undefined && {count: operation.count}), stacks});
    }
  },
};
