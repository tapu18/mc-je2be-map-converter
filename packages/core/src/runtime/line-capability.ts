import type { TextFormat } from "../command/arguments.ts";
import type { CommandIR, ExecuteStep } from "../command/parser.ts";
import { blockNbtForm, blockStepRejection, functionBlockArgumentRejection } from "../features/block_nbt/capability.ts";
import { entityNbtRejection } from "../features/entity_nbt/registration.ts";
import { entitySelectorNbtRejection } from "../features/entity_nbt/selector.ts";
import { noAiRejection } from "../features/entity_nbt/fields.ts";
import { itemConditionRejection } from "../features/item/command.ts";
import type { MappingLookup } from "../mappings/mappings.ts";
import { unsupportedSelectorArgument, type ExecutionHost } from "./context.ts";
import { compileModifier, entityConditionRejection, entityStorePathRejection, executeDimensionRejection } from "./execute-steps.ts";
import { clickRelationError, executorKinds, followExecutor, type ExecutorKinds, type GolemTags } from "./executor-kinds.ts";
import { profileHost, type HostProfile } from "./host-profile.ts";
import { terminalRoute } from "./command.ts";
import { runtimeCommandRejection } from "./runtime-command.ts";

/**
 * Why the runtime cannot run a line, by kind. The runtime rejects such a line when it runs (`compileExecute`), so a
 * data pack function line fails like a Java command failing at run time (#353, #679) and a chain needs another route.
 */
export type LineRejection = {
  kind: "executeTarget" | "executeAttacker" | "dimension" | "selectorNbt" | "entityCondition" | "entityStore" | "blockNbt" | "itemCondition" | "selectorArgument" | "blockTag" | "executeStep" | "entityNbt" | "runtimeCommand";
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
  for (const step of ir.context) {
    const dimension = executeDimensionRejection(step);
    if (dimension) return {kind: "dimension", error: dimension, step};
    const condition = entityConditionRejection(step);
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

/** A line that names the `NoAI` of an entity not known to be a copper golem (#1179). */
export const noAiLineRejection: LineRejection = {kind: "entityNbt", error: `unsupported entity NBT: ${noAiRejection}`};

/**
 * What depends on the entity, given what can execute the line: `execute on target|attacker` of an entity not known to be
 * an interaction (#1064), and `NoAI` of one not known to be a copper golem (#1179). The runtime decides when the line
 * runs, and fails it for the other entities.
 */
export function executorRejections(ir: CommandIR, executor: ExecutorKinds = executorKinds.unknown, golemTags?: GolemTags): LineRejection[] {
  const {sites, noAi} = followExecutor(ir, executor, golemTags), [site] = sites;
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
  const block = (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "block" ? step.nodes[2]?.value : undefined;
  if (block?.kind === "block" && block.tag) return {kind: "blockTag", error: `unsupported block tag: #${block.id} (${label})`, step};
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
