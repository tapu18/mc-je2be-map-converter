import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectEntities, type ExecutionContext, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { dataGetResult, executeStorageCommand } from "../storage/runtime.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { blockPosition } from "../../runtime/world.ts";
import type { NbtCompound, NbtTag } from "../../nbt/nbt.ts";
import { assessEntityNbt, entityNbtForm } from "./capability.ts";
import { readVirtualEntityValues, writeVirtualEntity } from "./virtual.ts";

const fail = (error: string): ExecutionResult => ({success: false, error});

type Selection = {entity: RuntimeEntity} | Extract<ExecutionResult, {success: false}>;

function selectOne(state: RuntimeState, context: ExecutionContext, node: ParsedNode): Selection {
  const entities = selectEntities(state.host, context, entityTarget(node.value)!, state.scores);
  if (!entities) return {success: false, error: "unsupported entity selection"};
  if (!entities.length) return {success: false, error: "no entity was found"};
  if (entities.length > 1) return {success: false, error: "only one entity is allowed"};
  return {entity: entities[0]!};
}

function executeWrite(state: RuntimeState, ir: CommandIR, context: ExecutionContext, entity: RuntimeEntity, write: "set" | "merge" | "remove"): ExecutionResult {
  const nodes = ir.command!.nodes;
  const target = nodes[3]!.value!;
  if (write === "merge" && target.kind === "nbt" && target.value.type === "compound") {
    return writeVirtualEntity(state.host, entity, [...target.value.value].map(([key, value]) => ({path: [{kind: "key", key}], value})), true);
  }
  if (target.kind !== "nbtPath") return fail("missing target path");
  if (write === "remove") return writeVirtualEntity(state.host, entity, [{path: target.path}]);
  const [, , , , , operation, sourceKind, source, sourcePath] = nodes;
  const assign = (value: NbtTag) => writeVirtualEntity(state.host, entity, [{path: target.path, value}]);
  if (operation?.name === "value" && sourceKind?.value?.kind === "nbt") return assign(sourceKind.value.value);
  const path = sourcePath?.value?.kind === "nbtPath" ? sourcePath.value.path : [];
  if (sourceKind?.name === "entity" && source) {
    const from = selectOne(state, context, source);
    if ("success" in from) return from;
    const matches = readVirtualEntityValues(state.host, from.entity, path);
    if (!matches.ok) return fail(matches.error);
    const value = matches.values.at(-1);
    return value ? assign(value) : fail("source path missing");
  }
  let root: NbtCompound | undefined;
  if (sourceKind?.name === "storage" && source?.value?.kind === "resource") root = state.storage.get(source.value.id);
  if (sourceKind?.name === "block" && source?.value?.kind === "coordinates") {
    root = state.host?.readBlockNbt?.(context.dimension, blockPosition(source, ir.source, context, state.host));
    if (!root) return fail("unsupported block NBT source: no block entity data exposed by the host");
  }
  const value = root && getNbtPath(root, path).at(-1);
  return value ? assign(value) : fail("source path missing");
}

/** Entity data commands and copies from an entity through the virtual NBT layer. */
export const entityNbtRuntime = {
  assess: assessEntityNbt,
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const form = entityNbtForm(ir);
    if (form?.status !== "runtime") return fail(`unsupported entity NBT: ${form?.reason ?? "not an entity NBT command"}`);
    const selection = selectOne(state, context, "write" in form ? form.target : form.read.target);
    if ("success" in selection) return selection;
    if ("write" in form) return executeWrite(state, ir, context, selection.entity, form.write);
    const {read} = form;
    const path = read.path?.value?.kind === "nbtPath" ? read.path.value.path : [];
    const matches = readVirtualEntityValues(state.host, selection.entity, path);
    if (!matches.ok) return fail(matches.error);
    const nodes = ir.command!.nodes;
    if (read.kind === "get") {
      const scale = nodes[4]?.value?.kind === "number" ? nodes[4].value.value : undefined;
      if (matches.values.length !== 1) return fail(matches.values.length ? "expected one value" : "no elements match the path");
      return dataGetResult(matches.values[0]!, scale);
    }
    return executeStorageCommand(state.storage, ir.command!, matches.values);
  },
};

/** The reasoned rejection for an entity NBT command the runtime cannot evaluate, instead of delegating it. */
export function entityNbtRejection(ir: CommandIR): string | undefined {
  const form = entityNbtForm(ir);
  return form?.status === "unsupported" ? `unsupported entity NBT: ${form.reason}` : undefined;
}
