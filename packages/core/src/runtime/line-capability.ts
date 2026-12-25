import type { TextFormat } from "../command/arguments.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../command/parser.ts";
import { blockNbtForm, blockStepRejection, functionBlockArgumentRejection } from "../features/block_nbt/capability.ts";
import { entityNbtForm } from "../features/entity_nbt/capability.ts";
import { entityNbtRejection } from "../features/entity_nbt/registration.ts";
import { equipmentReadProblem, itemPathKey, targetEntityType } from "../features/entity_nbt/virtual.ts";
import { entitySelectorNbtRejection } from "../features/entity_nbt/selector.ts";
import { noAiRejection } from "../features/entity_nbt/fields.ts";
import { executeSummonRejection } from "../features/entity/execute-summon.ts";
import { itemConditionRejection } from "../features/item/command.ts";
import type { MappingLookup } from "../mappings/mappings.ts";
import { unsupportedSelectorArgument, type ExecutionHost } from "./context.ts";
import { compileModifier, entityConditionRejection, entityStorePathRejection, executeDimensionRejection, selfTypeAfter } from "./execute-steps.ts";
import { clickRelationError, executorKinds, followExecutor, type ExecutorKinds, type StoppableTags } from "./executor-kinds.ts";
import { profileHost, type HostProfile } from "./host-profile.ts";
import { terminalRoute } from "./command.ts";
import { runtimeCommandRejection } from "./runtime-command.ts";

/**
 * Why the runtime cannot run a line, by kind. The runtime rejects such a line when it runs (`compileExecute`), so a
 * data pack function line fails like a Java command failing at run time (#353, #679) and a chain needs another route.
 */
export type LineRejection = {
  kind: "executeTarget" | "executeAttacker" | "dimension" | "selectorNbt" | "entityCondition" | "entityStore" | "blockNbt" | "itemCondition" | "selectorArgument" | "executeStep" | "entityNbt" | "runtimeCommand";
  error: string;
  /** The execute step at fault, for kinds that belong to one step. */
  step?: ExecuteStep;
};

/** An `execute if|unless items` step. */
export const isItemCondition = (step: ExecuteStep): boolean =>
  (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "items";

function itemStepRejection(step: ExecuteStep, mappings: MappingLookup | undefined): LineRejection | undefined {
  const error = isItemCondition(step) ? itemConditionRejection(step.nodes, mappings) : undefined;
  return error ? {kind: "itemCondition", error, step} : undefined;
}

/**
 * The rejections the runtime applies before compiling a line's execute steps: entity NBT
 * selectors anywhere in the line (including `return run`), then unknown dimensions and entity NBT conditions and stores of this level.
 * `items` also judges each step's item condition, for a caller that words uncompilable steps itself (chains).
 */
export function staticExecuteRejection(ir: CommandIR, items?: {mappings: MappingLookup | undefined}): LineRejection | undefined {
  const selector = entitySelectorNbtRejection(ir);
  if (selector) return {kind: "selectorNbt", error: selector};
  const holes = ir.macro?.arguments ?? [];
  const open = (node: ParsedNode) => holes.some(hole => hole.start < node.end && hole.end > node.start);
  let self: string | undefined;
  for (const step of ir.context) {
    const dimension = executeDimensionRejection(step);
    if (dimension) return {kind: "dimension", error: dimension, step};
    const summon = executeSummonRejection(step);
    if (summon) return {kind: "executeStep", error: summon, step};
    const condition = entityConditionRejection(step, self, open);
    self = selfTypeAfter(step, self, open);
    if (condition) return {kind: "entityCondition", error: condition, step};
    const store = entityStorePathRejection(step);
    if (store) return {kind: "entityStore", error: store, step};
    const block = blockStepRejection(step);
    if (block) return {kind: "blockNbt", error: block, step};
    const item = items && itemStepRejection(step, items.mappings);
    if (item) return item;
  }
}

/** The first execute step of this level that the host cannot compile. */
export function uncompilableStep(ir: CommandIR, host: ExecutionHost, textFormat?: TextFormat): ExecuteStep | undefined {
  return ir.context.find(step => !compileModifier(step, host, textFormat));
}

/** Why a terminal no runtime family claims cannot go to BE either: entity NBT and runtime-owned state (#771). */
export function ownedTerminalRejection(ir: CommandIR): LineRejection | undefined {
  const entity = entityNbtRejection(ir);
  if (entity) return {kind: "entityNbt", error: entity};
  const owned = runtimeCommandRejection(ir);
  return owned ? {kind: "runtimeCommand", error: owned} : undefined;
}

/** A line that names the `NoAI` of an entity not known to be one whose `NoAI` Bedrock reproduces (#1179, #1295). */
export const noAiLineRejection: LineRejection = {kind: "entityNbt", error: `unsupported entity NBT: ${noAiRejection}`};

/**
 * What depends on the entity, given what can execute the line: `execute on target|attacker` of an entity not known to be
 * an interaction (#1064), and `NoAI` of one not known to be one Bedrock can stop (#1179, #1295). The runtime decides when the line
 * runs, and fails it for the other entities.
 */
export function executorRejections(ir: CommandIR, executor: ExecutorKinds = executorKinds.unknown, tags?: StoppableTags): LineRejection[] {
  const {sites, noAi} = followExecutor(ir, executor, tags), [site] = sites;
  return [...site ? [{kind: site.relation === "target" ? "executeTarget" : "executeAttacker", error: clickRelationError(site.relation)} as const] : [], ...noAi.length ? [noAiLineRejection] : []];
}

/** The step text as written, e.g. `execute positioned over`, for diagnostics. Arguments are omitted. */
export function executeStepLabel(step: ExecuteStep): string {
  const literal = step.nodes[0]?.kind === "literal" ? ` ${step.nodes[0].name}` : "";
  return `execute ${step.kind}${literal}`;
}

/** Whether a step reads the world (blocks, chunks, biomes or heightmaps), as opposed to other execute features. */
export function readsWorldStep(step: ExecuteStep): boolean {
  const first = step.nodes[0]?.name;
  if (step.kind === "if" || step.kind === "unless") {
    return ["block", "blocks", "loaded", "biome"].includes(first ?? "") || first === "data" && step.nodes[1]?.name === "block";
  }
  return step.kind === "positioned" && first === "over";
}

/**
 * Why the host cannot compile a step: an argument the runtime does not evaluate when one is at fault (#783), otherwise
 * the subcommand itself.
 */
function executeStepRejection(step: ExecuteStep): LineRejection {
  const label = executeStepLabel(step);
  for (const {value} of step.nodes) {
    const argument = value?.kind === "selector" ? unsupportedSelectorArgument(value.selector) : undefined;
    if (!argument) continue;
    const tag = argument.value.kind === "resource" && argument.value.tag ? `=#${argument.value.id}` : "";
    return {kind: "selectorArgument", error: `unsupported selector argument: ${argument.key}${tag} (${label})`, step};
  }
  return {kind: "executeStep", error: `unsupported execute step: ${label}`, step};
}

/**
 * One execute level (no `return run`): the runtime's static rejections, unmapped item conditions when mappings are
 * given, then the first step the host cannot compile.
 */
export function executeLevelRejection(ir: CommandIR, host: ExecutionHost, options: {mappings?: MappingLookup; textFormat?: TextFormat} = {}): LineRejection | undefined {
  const rejection = staticExecuteRejection(ir);
  if (rejection) return rejection;
  for (const step of ir.context) {
    const item = itemStepRejection(step, options.mappings);
    if (item) return item;
    if (!compileModifier(step, host, options.textFormat)) return executeStepRejection(step);
  }
}

/**
 * Whether a host with this profile can run the line's execute steps and its entity NBT or runtime-owned terminal (#771), through `return run`
 * nesting. `executor` is what can execute the line, for `execute on target|attacker` and `NoAI`; "unchecked" leaves those to a caller
 * that follows the whole pack. Terminal commands that the runtime delegates to BE are judged separately (native rewriting).
 */
export function runtimeLineRejection(ir: CommandIR, profile: HostProfile, options: {mappings?: MappingLookup; textFormat?: TextFormat; executor?: ExecutorKinds | "unchecked"} = {}): LineRejection | undefined {
  const host = profileHost(profile);
  const [relation] = options.executor === "unchecked" ? [] : executorRejections(ir, options.executor);
  if (relation) return relation;
  for (let line: CommandIR = ir; ; line = line.command!.run!) {
    const rejection = executeLevelRejection(line, host, options);
    if (rejection) return rejection;
    if (!line.command?.run) {
      const args = functionBlockArgumentRejection(line.command);
      if (args) return {kind: "blockNbt", error: args};
      // As the runtime routes the terminal: a runtime family may claim it before entity NBT is rejected.
      if (!line.command || ["return", "function"].includes(line.command.name) || terminalRoute(line).kind !== "rejected") return;
      const block = blockNbtForm(line);
      if (block?.status === "unsupported") return {kind: "blockNbt", error: block.reason};
      return ownedTerminalRejection(line);
    }
  }
}

/** The entity whose stack a level of a line writes through `data`, `execute store`, `item replace` or `loot replace`. */
function writtenItemTargets(line: CommandIR): {step?: ExecuteStep; target: ParsedNode; /** The slot exists on other entities too. */ shared?: boolean}[] {
  const isItem = (path: ParsedNode | undefined) => path?.value?.kind === "nbtPath" && itemPathKey(path.value.path) === "Item";
  const targets = line.context.flatMap(step => step.kind === "store" && step.nodes[1]?.name === "entity" && isItem(step.nodes[3]) ? [{step, target: step.nodes[2]!}] : []);
  const {name, nodes = []} = line.command ?? {}, [operation, kind, target, argument] = nodes;
  if (kind?.name !== "entity" || !target) return targets;
  const slot = argument?.value?.kind === "word" ? argument.value.value : undefined;
  const writes = name === "data" ? operation?.name === "modify" ? isItem(argument)
    // Removing the whole item removes the entity, or empties a frame.
    : operation?.name === "remove" ? isItem(argument) && argument?.value?.kind === "nbtPath" && argument.value.path.length > 1
    : operation?.name === "merge" && argument?.value?.kind === "nbt" && argument.value.value.type === "compound" && argument.value.value.value.has("Item")
    : (name === "item" || name === "loot") && operation?.name === "replace" && (slot === "contents" || slot === "container.0");
  return writes ? [...targets, {target, shared: slot === "container.0"}] : targets;
}

export const itemWriteUnchecked = "Item: the runtime writes the stack of dropped items only; the line fails for item frames";
export const itemWriteReplaces = "Item: a new dropped item takes the place of the old one; Bedrock's own pickup delay starts again, and riders, vehicles and an unknown age are not carried over";

/**
 * What differs in lines that write the stack of a dropped item (#1353): the runtime replaces the entity, and cannot do the
 * same for an item frame. The second one is for targets whose type the line does not name.
 */
export function itemWriteWarnings(ir: CommandIR): string[] {
  const holes = ir.macro?.arguments ?? [];
  const open = (node: ParsedNode) => holes.some(hole => hole.start < node.end && hole.end > node.start);
  const warnings = new Set<string>();
  let self: string | undefined;
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    const written = writtenItemTargets(line);
    const check = ({target, shared}: {target: ParsedNode; shared?: boolean}) => {
      if ((open(target) ? undefined : targetEntityType(target.value, self)) === "minecraft:item") warnings.add(itemWriteReplaces);
      else if (!shared) warnings.add(itemWriteUnchecked);
    };
    for (const step of line.context) {
      written.filter(write => write.step === step).forEach(check);
      self = selfTypeAfter(step, self, open);
    }
    written.filter(write => !write.step).forEach(check);
  }
  return [...warnings];
}

/**
 * Equipment reads whose target type the line does not name, so that the runtime may fail them (#1180): conditions,
 * `data get entity`, storage copies from an entity and `function … with entity`, through `return run` nesting.
 * Reads the runtime rejects for a named type are {@link staticExecuteRejection}'s and the terminal checks'.
 * `executorless`: the line starts without an executor (a command block), so `@s` selects nothing until `as` or `summon`.
 */
export function equipmentReadWarnings(ir: CommandIR, {executorless = false}: {executorless?: boolean} = {}): string[] {
  const holes = ir.macro?.arguments ?? [];
  const open = (node: ParsedNode) => holes.some(hole => hole.start < node.end && hole.end > node.start);
  const warnings: string[] = [];
  const check = (target: ParsedNode | undefined, path: ParsedNode | undefined, self: string | undefined) => {
    if (!target || path?.value?.kind !== "nbtPath" || open(target)) return;
    if (!entered && target.value?.kind === "selector" && target.value.selector.variable === "s") return;
    const problem = equipmentReadProblem(path.value.path, targetEntityType(target.value, self));
    if (problem && "warning" in problem && !warnings.includes(problem.warning)) warnings.push(problem.warning);
  };
  let self: string | undefined, entered = !executorless;
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const step of line.context) {
      if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "data" && step.nodes[1]?.name === "entity") {
        check(step.nodes[2], step.nodes[3], self);
      }
      self = selfTypeAfter(step, self, open);
      entered ||= ["as", "summon", "on"].includes(step.kind);
    }
    if (line.command?.run) continue;
    const form = line.command && entityNbtForm(line);
    if (form?.status === "runtime" && "read" in form) check(form.read.target, form.read.path, self);
    const nodes = line.command?.name === "function" ? line.command.nodes : [];
    if (nodes[1]?.name === "with" && nodes[2]?.name === "entity") check(nodes[3], nodes[4], self);
  }
  return warnings;
}
