import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { dataGetResult, editNbt, executeStorageCommand, modificationValues, type SourceReader } from "../storage/runtime.ts";
import { readBlockPath } from "../item/legacy-count.ts";
import { isDisplayField } from "../entity/display-schema.ts";
import { displayTextSource } from "../text/resolve.ts";
import { mergeNbt } from "../../runtime/nbt-mutation.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { blockPosition } from "../../runtime/world.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { assessEntityNbt, entityNbtForm, entityNbtProblem, rootMergeRejection } from "./capability.ts";
import { matchVirtualEntityPath, writeVirtualEntity } from "./virtual.ts";
import type { EntityWrite } from "./fields.ts";

const fail = (error: string): Extract<ExecutionResult, {success: false}> => ({success: false, error});

type Selection = {entity: RuntimeEntity} | Extract<ExecutionResult, {success: false}>;

function selectOne(state: RuntimeState, context: ExecutionContext, node: ParsedNode): Selection {
  const entities = selectRuntimeEntities(state, context, entityTarget(node.value)!);
  if (!Array.isArray(entities)) return entities;
  if (!entities.length) return {success: false, error: "no entity was found"};
  if (entities.length > 1) return {success: false, error: "only one entity is allowed"};
  return {entity: entities[0]!};
}

/** Read the source of `data modify ... from|string entity|block`. */
function sourceReader(state: RuntimeState, ir: CommandIR, context: ExecutionContext): SourceReader {
  return (kind, node, path) => {
    if (kind === "entity") {
      const from = selectOne(state, context, node);
      if ("success" in from) return from;
      const matches = matchVirtualEntityPath(state.host, from.entity, path ?? [], irTextFormat(ir));
      return matches.ok ? matches.values : fail(matches.error);
    }
    const root = kind === "block" ? state.host?.readBlockNbt?.(context.dimension, blockPosition(node, ir.source, context, state.host)) : undefined;
    if (!root) return fail("unsupported block NBT source: no block entity data exposed by the host");
    return "success" in root ? root : readBlockPath(root, path ?? []);
  };
}

/** Java fails the whole command when any selected tag cannot take the edit, leaving the entity as it was. */
function targetProblem(nodes: ParsedNode[], targets: readonly NbtTag[]): string | undefined {
  const operation = nodes[4]!.name;
  if (operation === "merge") return targets.every(tag => tag.type === "compound") ? undefined : "expected a compound at the target path";
  if (targets.some(tag => ["byteArray", "intArray", "longArray"].includes(tag.type))) return "unsupported entity NBT: inserting into typed arrays is not supported";
  if (targets.some(tag => tag.type !== "list")) return "expected a list at the target path";
  const index = operation === "insert" && nodes[5]?.value?.kind === "number" ? nodes[5].value.value : 0;
  // A negative index counts from the end, where -1 appends.
  if (targets.some(tag => tag.type === "list" && (index < 0 ? -index - 1 : index) > tag.value.length)) return `invalid list index: ${index}`;
}

function executeWrite(state: RuntimeState, ir: CommandIR, context: ExecutionContext, entity: RuntimeEntity, write: "modify" | "merge" | "remove"): ExecutionResult {
  const nodes = ir.command!.nodes;
  const textFormat = irTextFormat(ir);
  const target = nodes[3]!.value!;
  const apply = (writes: readonly EntityWrite[], merge = false) => writeVirtualEntity(state.host, entity, writes, merge, textFormat, () => displayTextSource(state, entity.id));
  const literal = nodes.find(node => node.value?.kind === "nbt")?.value, blocks = literal?.kind === "nbt" ? literal.bedrockBlocks : undefined;
  const mergeRoot = (value: NbtCompound) => apply([...value.value].map(([key, value]) => ({path: [{kind: "key", key}], value, blocks})), true);
  if (write === "merge" && target.kind === "nbt" && target.value.type === "compound") return mergeRoot(target.value);
  if (target.kind !== "nbtPath") return fail("missing target path");
  if (write === "remove") return apply([{path: target.path}]);
  const values = modificationValues(nodes, state.storage, sourceReader(state, ir, context));
  if (!Array.isArray(values)) return values;
  const last = values.at(-1);
  if (!last) return fail("source path missing");
  if (nodes[4]!.name === "set") return apply([{path: target.path, value: last, blocks}]);
  if (target.path[0]?.kind !== "filter") {
    const first = target.path[0];
    // Lists of mixed types came with the SNBT text format in 1.21.5. Display NBT is normalized afterwards.
    const mixed = textFormat !== "json" || first?.kind === "key" && isDisplayField(first.key);
    return apply([{path: target.path, value: last, blocks, edit: root => {
      const problem = targetProblem(nodes, getNbtPath(root, target.path));
      if (problem) return problem;
      const result = editNbt(nodes, () => root, values, {mixed});
      return result.success ? result.result : result.error === "nothing changed" ? 0 : result.error;
    }}]);
  }
  const matches = matchVirtualEntityPath(state.host, entity, target.path, textFormat);
  if (!matches.ok) return fail(matches.error);
  if (!matches.values.length) return fail("nothing changed");
  const merged = nbt.compound({});
  for (const value of values) {
    if (value.type !== "compound") return fail("merge values must be compounds");
    mergeNbt(merged, value);
  }
  const reason = rootMergeRejection(merged, entity.type);
  return reason ? fail(`unsupported entity NBT: ${reason}`) : mergeRoot(merged);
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
    const value = matchVirtualEntityPath(state.host, selection.entity, path, irTextFormat(ir));
    if (!value.ok) return fail(value.error);
    if (!value.values.length) return fail("no elements match the path");
    const nodes = ir.command!.nodes;
    if (read.kind === "get") {
      // Java shows the whole NBT and returns 1.
      if (!read.path) return {success: true, result: 1};
      const scale = nodes[4]?.value?.kind === "number" ? nodes[4].value.value : undefined;
      return value.values.length === 1 ? dataGetResult(value.values[0]!, scale) : fail("expected one value");
    }
    return executeStorageCommand(state.storage, ir, () => value.values);
  },
};

/** The reasoned rejection for an entity NBT command the runtime cannot evaluate, instead of delegating it. */
export function entityNbtRejection(ir: CommandIR): string | undefined {
  const problem = entityNbtProblem(ir);
  return problem && `unsupported entity NBT: ${problem}`;
}
