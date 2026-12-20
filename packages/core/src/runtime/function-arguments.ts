import type { CommandIR, ParsedNode } from "../command/parser.ts";
import type { NbtCompound, NbtTag } from "../nbt/nbt.ts";
import type { RuntimeState } from "./command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext } from "./context.ts";
import { getNbtPath } from "./nbt-path.ts";
import { equipmentTargetRejection, matchVirtualEntityPath, unsupportedEntityPath } from "../features/entity_nbt/virtual.ts";
import type { ExecutionResult } from "./index.ts";
import { irTextFormat } from "../command/ir-codec.ts";
import { blockPosition } from "./world.ts";

/** Why `function … with entity` cannot read its arguments, decided from the path alone. */
export function functionEntityArgumentRejection(ir: CommandIR): string | undefined {
  const [, mode, type, , path] = ir.command?.name === "function" ? ir.command.nodes : [];
  if (mode?.name !== "with" || type?.name !== "entity") return;
  const nbtPath = path?.value?.kind === "nbtPath" ? path.value.path : undefined;
  const reason = unsupportedEntityPath(nbtPath, path ? ir.source.slice(path.start, path.end) : "") ?? equipmentTargetRejection(nbtPath, ir.command!.nodes[3]?.value);
  if (reason) return `unsupported entity NBT: ${reason}`;
}

type Values = {values: NbtTag[]} | {error: string};

/** Entity arguments come from the virtual NBT layer (#345, #465), so the path must start at a supported key. */
function entityValues(ir: CommandIR, state: RuntimeState, node: ParsedNode, path: ParsedNode | undefined, context: ExecutionContext): Values {
  const target = entityTarget(node.value);
  if (!target) return {error: "function entity arguments unavailable"};
  const reason = functionEntityArgumentRejection(ir);
  if (reason) return {error: reason};
  const nbtPath = path?.value?.kind === "nbtPath" ? path.value.path : undefined;
  const entities = selectRuntimeEntities(state, context, target);
  if (!Array.isArray(entities)) return {error: entities.error};
  if (!entities.length) return {error: "no entity was found"};
  if (entities.length > 1) return {error: "only one entity is allowed"};
  const matches = matchVirtualEntityPath(state.host, entities[0]!, nbtPath!, irTextFormat(ir));
  return matches.ok ? {values: matches.values} : {error: matches.error};
}

function sourceNbt(state: RuntimeState, type: string, node: ParsedNode, source: string, context: ExecutionContext): NbtTag | Extract<ExecutionResult, {success: false}> | undefined {
  const value = node.value;
  if (type === "storage" && value?.kind === "resource") return state.storage.get(value.id);
  if (type === "block" && value?.kind === "coordinates" && value.coordinates.length === 3) {
    const position = blockPosition(node, source, context, state.host);
    // The BDS host exposes block entity data only through readBlockNbt, like `execute if block` (#555).
    const nbt = state.host?.readBlockNbt?.(context.dimension, position) ?? state.host?.readBlock(context.dimension, position)?.nbt;
    if (!nbt) return;
    if ("success" in nbt) return nbt;
    if (nbt.type !== "compound") return;
    const data = new Map(nbt.value);
    for (const [index, key] of ["x", "y", "z"].entries()) data.set(key, {type: "int", value: position[index]!});
    return {type: "compound", value: data};
  }
}

type FunctionArguments = { ok: true; value?: NbtCompound } | { ok: false; reason: string };

export function readFunctionArguments(ir: CommandIR, state: RuntimeState, context: ExecutionContext): FunctionArguments {
  const [, mode, type, target, path] = ir.command!.nodes;
  if (!mode) return {ok: true};
  if (mode.value?.kind === "nbt" && mode.value.value.type === "compound") return {ok: true, value: mode.value.value};
  if (mode.name !== "with" || !type || !target) return {ok: false, reason: "unsupported function arguments"};
  let values: NbtTag[];
  if (type.name === "entity") {
    const read = entityValues(ir, state, target, path, context);
    if ("error" in read) return {ok: false, reason: read.error};
    values = read.values;
  } else {
    const root = sourceNbt(state, type.name, target, ir.source, context);
    if (!root) return {ok: false, reason: `function ${type.name} arguments unavailable`};
    if ("success" in root) return {ok: false, reason: root.error};
    values = path?.value?.kind === "nbtPath" ? getNbtPath(root, path.value.path) : [root];
  }
  const value = values[0];
  if (values.length !== 1 || value?.type !== "compound") return {ok: false, reason: "function argument path must select one compound"};
  return {ok: true, value};
}
