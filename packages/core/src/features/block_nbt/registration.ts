import type { ItemBlocks, NbtPathNode, TextFormat } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext, type ExecutionHost, type Position } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { blockPosition } from "../../runtime/world.ts";
import { nbt, type NbtCompound } from "../../nbt/nbt.ts";
import { matchVirtualEntityPath } from "../entity_nbt/virtual.ts";
import { dataGetResult, editNbt, executeStorageCommand, modificationValues, storageLists, type SourceReader } from "../storage/runtime.ts";
import { rollLoot } from "../loot/evaluate.ts";
import { assessBlockNbt, blockNbtForm } from "./capability.ts";

type Failure = Extract<ExecutionResult, {success: false}>;
const fail = (error: string): Failure => ({success: false, error});

/** The Java block entity NBT the host exposes, `shared` when the caller only reads it. Java fails the command for a block without a block entity. */
export function readBlockRoot(state: RuntimeState, context: ExecutionContext, node: ParsedNode, source: string, shared = false): NbtCompound | Failure {
  const {host} = state;
  if (!host?.readBlockNbt) return fail("unsupported block NBT: no block entity data exposed by the host");
  return host.readBlockNbt(context.dimension, blockPosition(node, source, context, host), shared)
    ?? fail("the target block is not loaded or exposes no container to the Script API");
}

/** Change a container's NBT through the host. `path` is what the command writes, if it names one. */
export function editContainer(host: ExecutionHost, dimension: string, position: Position, edit: (root: NbtCompound) => ExecutionResult, textFormat: TextFormat, path?: readonly NbtPathNode[], blocks?: ItemBlocks): ExecutionResult {
  if (!host.editBlockNbt) return fail("unsupported block NBT: the host cannot write block entities");
  // Java 1.20.4 reads `Count` as a signed byte and drops a stack without items (#380). Later versions read such a count as one.
  if (!path?.some(node => node.kind === "key" && node.legacyCount)) return host.editBlockNbt(dimension, position, edit, textFormat, blocks);
  return host.editBlockNbt(dimension, position, root => {
    const result = edit(root), items = root.value.get("Items");
    if (result.success && items?.type === "list") items.value = items.value.filter(item => {
      const count = item.type === "compound" ? item.value.get("count") : undefined;
      if (item.type !== "compound" || typeof count?.value !== "number") return true;
      const amount = (count.value << 24) >> 24;
      item.value.set("count", nbt.int(amount));
      return amount > 0;
    });
    return result;
  }, textFormat, blocks);
}

/** Read the source of `data modify ... from|string block|entity`. */
function sourceReader(state: RuntimeState, ir: CommandIR, context: ExecutionContext): SourceReader {
  return (kind, node, path) => {
    if (kind === "block") {
      const root = readBlockRoot(state, context, node, ir.source);
      return "success" in root ? root : path ? getNbtPath(root, path) : [root];
    }
    const target = kind === "entity" ? entityTarget(node.value) : undefined;
    if (!target || !path) return fail("unsupported block NBT: unsupported value source");
    const entities = selectRuntimeEntities(state, context, target);
    if (!Array.isArray(entities)) return entities;
    if (entities.length !== 1) return fail(entities.length ? "only one entity is allowed" : "no entity was found");
    const matches = matchVirtualEntityPath(state.host, entities[0]!, path, irTextFormat(ir));
    return matches.ok ? matches.values : fail(matches.error);
  };
}

/**
 * `LootTable set value`: Java unpacks the table when the container is next opened; Bedrock scripts cannot store it, so the
 * container is filled now (#1032). Who opens it is not known yet, so `this` is the executor.
 */
function fillFromTable(state: RuntimeState, ir: CommandIR, context: ExecutionContext, form: {target: ParsedNode; table: string}): ExecutionResult {
  const {host} = state, {dimension} = context;
  if (!host?.itemCommand) return fail("unsupported block NBT: the host cannot fill containers");
  const position = blockPosition(form.target, ir.source, context, host);
  const stacks = rollLoot(state, form.table, {...context, position: position.map(n => n + 0.5) as Position});
  return typeof stacks === "string" ? fail("unsupported: " + stacks) : host.itemCommand({kind: "lootFill", dimension, position, stacks});
}

/** `data` commands that read or write the `Items` of containers (#889). */
export const blockNbtRuntime = {
  assess: assessBlockNbt,
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const form = blockNbtForm(ir);
    if (form?.status !== "runtime") return fail(form?.reason ?? "unsupported block NBT: not a block NBT command");
    const {nodes} = ir.command!;
    if (form.kind === "loot") return fillFromTable(state, ir, context, form);
    const readSource = sourceReader(state, ir, context);
    if (form.kind === "storage") return executeStorageCommand(state.storage, ir, readSource);
    if (form.kind === "read") {
      const root = readBlockRoot(state, context, form.target, ir.source, true);
      if ("success" in root) return root;
      const matches = form.path.value?.kind === "nbtPath" ? getNbtPath(root, form.path.value.path) : [];
      if (matches.length !== 1) return fail(matches.length ? "expected one value" : "no elements match the path");
      return dataGetResult(matches[0]!, nodes[4]?.value?.kind === "number" ? nodes[4].value.value : undefined);
    }
    const values = form.operation === "modify" ? modificationValues(nodes, state.storage, readSource) : [];
    if (!Array.isArray(values)) return values;
    const {host} = state;
    if (!host) return fail("unsupported block NBT: the host cannot write block entities");
    const written = nodes[3]?.value, literal = nodes.find(node => node.value?.kind === "nbt")?.value;
    return editContainer(host, context.dimension, blockPosition(form.target, ir.source, context, host),
      root => editNbt(nodes, () => root, values, storageLists(irTextFormat(ir))), irTextFormat(ir), written?.kind === "nbtPath" ? written.path : undefined,
      literal?.kind === "nbt" ? literal.bedrockBlocks : undefined);
  },
};
