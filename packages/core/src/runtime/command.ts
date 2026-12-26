import { displayRuntime } from "../features/entity/display.ts";
import { interactionRuntime } from "../features/entity/interaction-runtime.ts";
import { itemCommandRejection, itemRuntime } from "../features/item/command.ts";
import { lootCommandRejection, lootRuntime } from "../features/loot/command.ts";
import type { LootTable } from "../features/loot/table.ts";
import { lecternJavaVersion, lecternPlacement } from "../features/lectern/placement.ts";
import type { CommandIR } from "../command/parser.ts";
import type { NbtCompound } from "../nbt/nbt.ts";
import type { CommandResult, ExecutionResult } from "./index.ts";
import { blockNbtRuntime } from "../features/block_nbt/registration.ts";
import { clickRuntime, clickText } from "../features/text/click.ts";
import { nbtTextRuntime, resolveNbtText } from "../features/text/nbt-text.ts";
import { scoreRuntime } from "../features/score/registration.ts";
import { Scoreboard } from "./scores.ts";
import { StorageState } from "../features/storage/runtime.ts";
import { storageRuntime } from "../features/storage/registration.ts";
import { scheduleRuntime } from "../features/schedule/registration.ts";
import { ScheduleState } from "../features/schedule/runtime.ts";
import { entityNbtRejection, entityNbtRuntime } from "../features/entity_nbt/registration.ts";

import { defaultExecutionContext, dimensionId, type ExecutionContext, type ExecutionHost, type FunctionLine, type RewardCall } from "./context.ts";
import { applyStores, compileModifier, type ExecuteBranch, type Store } from "./execute-steps.ts";
import { staticExecuteRejection } from "./line-capability.ts";
import { runtimeCommandRejection } from "./runtime-command.ts";
import { executeWorldCommand, isRuntimeSetblock } from "./world.ts";
import { irGrammarVersion, irTextFormat, setIrTextFormat } from "../command/ir-codec.ts";
import type { TextFormat } from "../command/arguments.ts";
import { expandMacro } from "../command/macro-arguments.ts";
import { readFunctionArguments } from "./function-arguments.ts";
import type { EntityTypeTags } from "./datapacks.ts";

export type { ExecutionContext, FunctionLine, RewardCall } from "./context.ts";
export { defaultExecutionContext } from "./context.ts";

import { PredicateState } from "./predicates.ts";
import { FunctionTable } from "./function-table.ts";
import { AdvancementState } from "../features/advancement/state.ts";
import { advancementRuntime, readAdvancementCommand } from "../features/advancement/command.ts";

import { summonRuntime } from "../features/entity/summon.ts";
import { markerRuntime } from "../features/entity/marker.ts";
import { killRuntime } from "../features/entity/kill.ts";
import { rotateRuntime } from "../features/entity/rotate.ts";
import { nativeTargetsRuntime } from "../features/entity/native-targets.ts";
import { timeQueryRuntime } from "../features/time/query.ts";
import { bossbarRuntime } from "../features/bossbar/command.ts";
import { BossbarState } from "../features/bossbar/state.ts";
import { gameRuleRuntime, gameRuleSetting } from "../features/game_rule/command.ts";
import { randomRuntime } from "../features/random/command.ts";
import { spectateRuntime } from "../features/spectate/command.ts";
import { attributeRuntime } from "../features/attribute/command.ts";
import { damageRuntime } from "../features/damage/command.ts";
import { experienceRuntime } from "../features/player/experience.ts";

const synchronousFamilies = [displayRuntime, markerRuntime, interactionRuntime, summonRuntime, scoreRuntime, storageRuntime, blockNbtRuntime, scheduleRuntime, entityNbtRuntime, itemRuntime, lootRuntime, killRuntime, rotateRuntime, timeQueryRuntime, gameRuleRuntime, randomRuntime, bossbarRuntime, spectateRuntime, attributeRuntime, damageRuntime, experienceRuntime] as const;
export const runtimeFamilies = [...synchronousFamilies, nativeTargetsRuntime, advancementRuntime, clickRuntime, nbtTextRuntime] as const;

/**
 * Whether the runtime evaluates this line's terminal itself rather than delegating it to `ExecutionHost.runNative`.
 * Execute modifiers are always runtime-evaluated; this only classifies the command after them.
 */
export function evaluatesInRuntime(ir: CommandIR): boolean {
  const command = ir.command;
  if (!command) return ir.context.length > 0;
  if (command.name === "return") {
    if (command.run) return evaluatesInRuntime(command.run);
    return command.nodes[0]?.value?.kind === "number" || command.nodes[0]?.name === "fail";
  }
  if (command.name === "trigger") return true;
  if (command.name === "function") return command.nodes[0]?.value?.kind === "resource";
  const lectern = lecternPlacement(command);
  if (lectern && !("reason" in lectern) && irGrammarVersion(ir) === lecternJavaVersion) return true;
  const block = command.nodes[1]?.value;
  if (command.name === "setblock" && block?.kind === "block" && (block.sign || block.container)) return true;
  return runtimeFamilies.some(family => family.assess({status: "parsed", ir}).status === "runtime") || isRuntimeSetblock(command);
}

/** Runtime state shared across commands. */
export class RuntimeState {
  readonly scores = new Scoreboard();
  readonly storage = new StorageState();
  readonly schedule = new ScheduleState();
  readonly advancements = new AdvancementState();
  readonly bossbars = new BossbarState();
  readonly predicates = new PredicateState(this.scores);
  readonly lootTables = new Map<string, LootTable>();
  readonly functions = new FunctionTable();
  readonly functionTags = new Map<string, string[]>();
  /** Functions the host runs with a Bedrock implementation (#1152). `functions` also has them, without lines. */
  readonly bedrockFunctions = new Set<string>();
  entityTypeTags: EntityTypeTags | undefined;
  /** The Java blocks of each block tag that a condition names (#1275). */
  readonly blockTags = new Map<string, readonly string[]>();
  /** Compiled execute modifiers of executed lines (#648). Not saved. */
  readonly preparedLines: PreparedLines = new WeakMap();
  host: ExecutionHost | undefined;
  /** The function line whose frame is running, so a host report without an origin can name it (#905). Not saved. */
  executing: FunctionLine | undefined;

  constructor(host?: ExecutionHost) {
    this.host = host;
  }
}

/** Advance one tick and yield its callbacks in registration order. */
export function* scheduledFunctionCalls(state: RuntimeState): IterableIterator<{id: string; ir: CommandIR}> {
  for (const target of state.schedule.advanceTick()) {
    const names = target.tag ? state.functionTags.get(target.id) ?? [] : [target.id];
    for (const id of names) {
      if (!state.functions.has(id)) continue;
      yield {id, ir: functionCall(id)};
    }
  }
}

export function functionCall(id: string): CommandIR {
  const source = `function ${id}`;
  return {source, context: [], command: {name: "function", nodes: [
    {kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id, tag: false}},
  ]}};
}

/** Run one tick's callbacks using the game loop's execution source. */
export function advanceScheduledTick(state: RuntimeState, budget: ExecutionBudget = defaultExecutionBudget, context: ExecutionContext = defaultExecutionContext(state.host)): {id: string; result: CommandResult}[] {
  const outcomes: {id: string; result: CommandResult}[] = [];
  for (const {id, ir} of scheduledFunctionCalls(state)) outcomes.push({id, result: executeCommand(state, ir, budget, context)});
  return outcomes;
}

/** Per-invocation safety limits, independent of Java's unmeasured limits.
 * A branch is charged once for each context a fan-out creates: each entity an `as`/`at`/`on` step selects (except `@s`,
 * which keeps its branch) and each function a tag runs. Conditions and plain function calls continue their branch (#681).
 */
export interface ExecutionBudget { instructions: number; depth: number; branches: number }
type BudgetLimit = keyof ExecutionBudget | "time";
/** Where and how far execution got when a budget stopped it (#681). */
export interface BudgetDiagnostic {
  limit: BudgetLimit;
  /** The innermost function line running at that point; absent for a line run outside a function. */
  origin?: FunctionLine;
  /** The command being run or, for branches, the line whose step fanned out. */
  source: string;
  instructions: number;
  branches: number;
  depth: number;
}
export type BudgetExceeded = {success: false; error: `${"instruction" | "depth" | "branch" | "time"} budget exceeded`; budget: BudgetDiagnostic};
const budgetErrors = {instructions: "instruction budget exceeded", depth: "depth budget exceeded", branches: "branch budget exceeded", time: "time budget exceeded"} as const;

/** `test:loop line 1 (function test:loop): 12 branches, 130 instructions, depth 129` */
export function describeBudget(budget: BudgetDiagnostic): string {
  const where = budget.origin ? `${budget.origin.function} line ${budget.origin.line} (${budget.source})` : budget.source;
  return `${where}: ${budget.branches} branches, ${budget.instructions} instructions, depth ${budget.depth}`;
}
// Slow work is the host deadline's to stop: no branch count matches a time (docs/findings/08-性能/1242-branch-budget.md, #1364).
export const defaultExecutionBudget: ExecutionBudget = {instructions: 100000, depth: 128, branches: 10000};
export type Outcome = ExecutionResult & {
  returned?: boolean; explicitReturn?: boolean; rewards?: RewardCall[];
  /** `return run` of a missing function: the function ends, but nothing that waits for its result hears of it (#1379). */
  abandoned?: boolean;
  /** What the functions a line called count as run commands: one for each call, and each of its lines (#1666). */
  calledCommands?: number;
  /** The stores already have every result of the line: a function called from a function before Java 1.20.3 (#1666). */
  stored?: boolean;
};
type NativeRequest = {kind: "native"; command: NonNullable<CommandIR["command"]>; context: ExecutionContext; source: string};
type Request = {kind: "command"; ir: CommandIR; depth: number; context: ExecutionContext; origin?: FunctionLine; /** Stores of the caller that also take this line's results (#1666). */ stores?: readonly Store[] | undefined} | {kind: "branch"} | {kind: "checkTime"} | NativeRequest | {kind: "click"; ir: CommandIR; context: ExecutionContext};
export type Frame<T = Outcome> = Generator<Request, T, Outcome>;
/** Called before each delegated command or click display, with the request, so a host can project state the command may read. */
type BeforeNative = (request: NativeRequest | {kind: "click"; ir: CommandIR; context: ExecutionContext}) => Extract<ExecutionResult, {success: false}> | undefined;

/** Execute supported commands using an explicit stack of suspended frames. The host may supply a shared tick deadline. */
export function executeCommand(state: RuntimeState, ir: CommandIR, budget: ExecutionBudget = defaultExecutionBudget, context: ExecutionContext = defaultExecutionContext(state.host), beforeNative?: BeforeNative, continueAfterUnknownNative = false, timeExpired?: () => boolean): CommandResult {
  if (Object.values(budget).some(limit => !Number.isSafeInteger(limit) || limit < 0)) return {success: false, error: "invalid execution budget"};
  const frames: Frame[] = [];
  // The function line each frame belongs to, so delegated commands can name where they came from.
  const origins: (FunctionLine | undefined)[] = [];
  // The source and depth of each frame, for budget diagnostics.
  const lines: {source: string; depth: number}[] = [];
  let instructions = 0, branches = 0;
  let request: Request = {kind: "command", ir, depth: 0, context: {...context, dimension: dimensionId(context.dimension)}};
  let value: Outcome = {success: true, result: 0};
  let unknown = false;
  const exceeded = (limit: BudgetLimit, origin: FunctionLine | undefined, line: {source: string; depth: number}): BudgetExceeded => {
    if (origin) state.host?.functionFailure?.(origin.function, origin.line, budgetErrors[limit], line.source);
    state.host?.executionCharged?.(instructions, branches);
    return {success: false, error: budgetErrors[limit], budget: {limit, ...origin && {origin: {...origin}}, source: line.source, instructions, branches, depth: line.depth}};
  };
  while (true) {
    if (timeExpired?.()) {
      const origin = origins[origins.length - 1];
      return request.kind === "command"
        ? exceeded("time", request.origin ?? origin, {source: request.ir.source, depth: request.depth})
        : exceeded("time", origin, lines[lines.length - 1]!);
    }
    if (request.kind === "command") {
      const origin = request.origin ?? origins[origins.length - 1];
      const line = {source: request.ir.source, depth: request.depth};
      if (++instructions > budget.instructions) return exceeded("instructions", origin, line);
      if (request.depth > budget.depth) return exceeded("depth", origin, line);
      const family = directFamily(state, request.ir);
      // Same outcome as the frame below for a plain line whose terminal a synchronous family evaluates, without a generator.
      if (family) {
        value = family.execute(state, request.ir, request.context);
        if (request.stores) applyStores({stores: request.stores}, value);
        const rewards = state.host?.takeRewards?.();
        if (rewards?.length) {
          origins.push(origin);
          lines.push(line);
          frames.push(runRewards(rewards, request.depth, value));
        }
      } else {
        origins.push(origin);
        lines.push(line);
        frames.push(execute(state, request.ir, request.depth, request.context, request.stores));
      }
    } else if (request.kind === "native" || request.kind === "click") {
      const failure = beforeNative?.(request);
      if (failure) return failure;
      const native = request.kind === "click" ? state.host?.showClickText?.(request.ir, request.context)
        : state.host?.runNative?.(request.command, request.context, request.source, origins[origins.length - 1]);
      if (native && "status" in native) {
        if (!continueAfterUnknownNative) return native;
        // The converter has ruled out consumers of this result. Keep evaluating independent branches and lines.
        unknown = true;
        value = fail("native command queued");
      } else value = native ?? fail("unsupported command");
      // A native `tp` runs as the entity it moves. Settling an entity that did not move changes nothing.
      if (request.kind === "native" && value.success && ["tp", "teleport"].includes(request.command.name) && request.context.executor !== undefined) {
        state.host?.settleTeleport?.(request.context.executor, movesExecutor(request.command));
      }
    } else if (request.kind === "branch" && ++branches > budget.branches) return exceeded("branches", origins[origins.length - 1], lines[lines.length - 1]!);
    while (frames.length) {
      state.executing = origins[origins.length - 1];
      const next = frames[frames.length - 1]!.next(value);
      if (!next.done) { request = next.value; break; }
      value = next.value;
      frames.pop();
      origins.pop();
      lines.pop();
    }
    if (frames.length) continue;
    state.host?.executionCharged?.(instructions, branches);
    return unknown ? {status: "unknown"}
      : value.success ? {success: true, result: value.result} : {success: false, error: value.error};
  }
}

/** Whether a `tp` moves its executor: `tp @s …`, or `tp …` without targets. */
const movesExecutor = ({nodes}: NonNullable<CommandIR["command"]>): boolean => {
  const targets = nodes.find(node => node.kind === "argument" && node.name === "targets")?.value;
  return !targets || targets.kind === "selector" && targets.selector.variable === "s";
};

/** Run reward functions after the command that achieved them. The command's own outcome stays. */
function* runRewards(rewards: readonly RewardCall[], depth: number, outcome: Outcome): Frame {
  for (const reward of rewards) yield {kind: "command", ir: functionCall(reward.id), depth: depth + 1, context: reward.context};
  return outcome;
}

/** The family that `execute` would call for a line without macro, rejection or execute modifiers. */
function directFamily(state: RuntimeState, ir: CommandIR): typeof synchronousFamilies[number] | undefined {
  const name = ir.command?.name;
  if (ir.macro || ir.context.length || !name || name === "return" || name === "function") return;
  if (typeof prepareExecute(state, ir) === "string") return;
  const route = terminalRoute(ir);
  return route.kind === "family" ? route.family : undefined;
}

function* execute(state: RuntimeState, ir: CommandIR, depth: number, context: ExecutionContext, stores: readonly Store[] = []): Frame {
  if (ir.macro) return fail("macro requires function arguments");
  const prepared = prepareExecute(state, ir);
  if (typeof prepared === "string") return fail(prepared);
  const modifiers = prepared;
  let branches: ExecuteBranch[] = [{context, stores}];
  let failure: Outcome = fail("no execution targets");
  for (const [index, modifier] of modifiers.entries()) {
    const next: ExecuteBranch[] = [];
    const terminal = !ir.command && index === modifiers.length - 1;
    for (const branch of branches) {
      // Many branches can each run a slow step that yields nothing, so let the deadline stop between them (#1364).
      if (branches.length > 1) yield {kind: "checkTime"};
      const result = yield* modifier!(state, branch, depth, ir.source, terminal);
      if ("success" in result) {
        if (result.error !== "condition failed") return result;
        if (!result.skipStores) applyStores(branch, result);
        failure = result;
      } else {
        for (const child of result) next.push(child);
      }
    }
    branches = next;
  }

  if (!ir.command && branches.some(branch => branch.conditionOutcome === undefined)) {
    // A rejected macro has source for diagnostics but no executable IR.
    return fail(ir.context.length === 0 && ir.source.startsWith("$") ? SKIPPED + "unsupported macro template" : "missing command");
  }
  let total = 0;
  let succeeded = false;
  let calledCommands = 0;
  let last: Outcome = failure;
  for (const branch of branches) {
    if (branches.length > 1) yield {kind: "checkTime"};
    let outcome: Outcome = branch.conditionOutcome ?? (yield* executeTerminal(state, ir, depth, branch));
    if (!outcome.success && outcome.error.startsWith("unsupported")) {
      if (!state.host?.unsupportedLine) return outcome;
      // The line fails like a Java command, so its stores see the failure (#679).
      outcome = {...outcome, error: SKIPPED + outcome.error};
    }
    if (!outcome.stored) applyStores(branch, outcome);
    calledCommands += outcome.calledCommands ?? 0;
    const achieved = state.host?.takeRewards?.();
    if (outcome.rewards || achieved?.length) {
      const {rewards = [], ...result} = outcome;
      // Java applies the command's result and all criterion updates before running the reward functions.
      outcome = yield* runRewards([...rewards, ...achieved ?? []], depth, result);
    }
    if (outcome.returned) return outcome;
    last = outcome;
    if (outcome.success) { total += outcome.result; succeeded = true; }
  }
  return branches.length <= 1 ? last : {...succeeded ? {success: true, result: total} : last, calledCommands};
}

const fail = (error: string): ExecutionResult => ({success: false, error});
/** Prefix of a line's failure when the host continues after unsupported lines (#679). Does not start with `unsupported`. */
export const SKIPPED = "skipped: ";
export const UNKNOWN_FUNCTION = "unknown function";
const NO_RESULT = "no result";
/** A command that never reported a result, such as a function that ended without `return`. Stores are not written. */
export const noResult = (): ExecutionResult => fail(NO_RESULT);
export const isNoResult = (outcome: CommandResult): boolean => outcome.success === false && outcome.error === NO_RESULT;

type Modifier = NonNullable<ReturnType<typeof compileModifier>>;
type Prepared = string | readonly Modifier[];

/*
 * Per-line analysis that depends only on the parsed line, the host and the text format is reused across executions
 * (#648). Function lines keep their IR objects from load, and IR is not mutated after it is built. Compiled modifiers
 * hold no per-execution state; a different host, its native block condition mode, or text format recompiles.
 * Modifiers capture the host, which can reach the state and its lines, so their cache belongs to the state rather than
 * to a module-level WeakMap whose values would keep their own keys alive.
 */
export type PreparedLines = WeakMap<CommandIR, {host: ExecutionHost | undefined; nativeBlocks: boolean | undefined; format: TextFormat; prepared: Prepared}>;
const routes = new WeakMap<CommandIR, {format: TextFormat; route: TerminalRoute}>();

/** The line's static rejection, or its compiled execute modifiers. Validates the whole chain before any condition runs. */
export function prepareExecute(state: RuntimeState, ir: CommandIR): Prepared {
  const host = state.host, nativeBlocks = host?.nativeBlockConditions, format = irTextFormat(ir);
  const cached = state.preparedLines.get(ir);
  if (cached && cached.host === host && cached.nativeBlocks === nativeBlocks && cached.format === format) return cached.prepared;
  const prepared = compileExecute(host, ir);
  state.preparedLines.set(ir, {host, nativeBlocks, format, prepared});
  return prepared;
}

function compileExecute(host: ExecutionHost | undefined, ir: CommandIR): Prepared {
  const rejection = staticExecuteRejection(ir);
  if (rejection) return rejection.error;
  const modifiers = ir.context.map(step => compileModifier(step, host, irTextFormat(ir)));
  // Validate the whole chain before any condition can run a function or write a result.
  if (modifiers.some(modifier => !modifier)) return "unsupported execute step";
  return modifiers as Modifier[];
}

type TerminalRoute = {kind: "click"} | {kind: "nbtText"} | {kind: "targets"} | {kind: "advancement"; command: NonNullable<ReturnType<typeof readAdvancementCommand>>}
  | {kind: "family"; family: typeof synchronousFamilies[number]} | {kind: "rejected"; error: string} | {kind: "world"};

/** How a terminal other than `return` and `function` runs. Depends only on the line and its text format. */
export function terminalRoute(ir: CommandIR): TerminalRoute {
  const format = irTextFormat(ir);
  const cached = routes.get(ir);
  if (cached?.format === format) return cached.route;
  const route = routeTerminal(ir);
  routes.set(ir, {format, route});
  return route;
}

function routeTerminal(ir: CommandIR): TerminalRoute {
  if (clickText(ir)) return {kind: "click"};
  if (nbtTextRuntime.assess({status: "parsed", ir}).status === "runtime") return {kind: "nbtText"};
  const advancement = readAdvancementCommand(ir);
  if (advancement) return {kind: "advancement", command: advancement};
  const family = synchronousFamilies.find(entry => entry.assess({status: "parsed", ir}).status === "runtime");
  if (family) return {kind: "family", family};
  if (nativeTargetsRuntime.assess({status: "parsed", ir}).status === "runtime") return {kind: "targets"};
  // Entity NBT and runtime-owned state have no native BE counterpart: report why instead of delegating it (#771).
  const rejection = entityNbtRejection(ir) ?? runtimeCommandRejection(ir) ?? itemCommandRejection(ir) ?? lootCommandRejection(ir);
  return rejection ? {kind: "rejected", error: rejection.startsWith("unsupported") ? rejection : "unsupported: " + rejection} : {kind: "world"};
}

function* executeTerminal(state: RuntimeState, ir: CommandIR, depth: number, {context, stores}: ExecuteBranch): Frame {
  let outcome: Outcome;
  const command = ir.command;
  if (!command) outcome = fail("missing command");
  else if (command.name === "return") {
    const value = command.nodes[0]?.value;
    if (command.run) {
      const ran = yield {kind: "command", ir: command.run, depth, context};
      if (!ran.success && ran.error === UNKNOWN_FUNCTION) outcome = {...ran, returned: true, abandoned: true};
      // Java returns failure when the run command produced no result (#468).
      else outcome = isNoResult(ran) && !ran.abandoned ? {success: false, error: "return fail", returned: true} : {...ran, returned: true};
    }
    else if (value?.kind === "number") outcome = {success: true, result: value.value, returned: true};
    else if (command.nodes[0]?.name === "fail") outcome = {success: false, error: "return fail", returned: true};
    else outcome = fail("unsupported return");
  } else if (command.name === "function") {
    const target = command.nodes[0]?.value;
    if (target?.kind !== "resource") outcome = fail("unsupported function");
    else {
      const names = target.tag ? state.functionTags.get(target.id) : [target.id];
      if (!names || names.some(name => !state.functions.has(name))) outcome = fail(UNKNOWN_FUNCTION);
      else {
        const input = readFunctionArguments(ir, state, context);
        if (!input.ok) return fail(input.reason);
        // Before Java 1.20.3 a function called from a function reports 0 before it runs, and nothing after it. The
        // caller's stores take the result of each line instead, also when the function is called from outside (#1666).
        const legacy = command.legacyResult === true, nested = legacy && depth > 0;
        if (nested) applyStores({stores}, {success: true, result: 0});
        const lineStores = legacy && stores.length ? stores : undefined;
        let commands = 0;
        let total = 0;
        let results = 0;
        let single: Outcome | undefined;
        for (const name of names) {
          // A tag fans out to each of its functions; a plain call continues the caller's branch (#681).
          if (target.tag) yield {kind: "branch"};
          state.host?.functionStarted?.(name);
          if (state.bedrockFunctions.has(name)) {
            single = state.host?.bedrockFunction?.(name, context, input.value) ?? fail("no Bedrock implementation");
            if (single.success) single = {...single, explicitReturn: true};
            else if (!isNoResult(single)) state.host?.functionFailure?.(name, 0, single.error);
            if (nested) applyStores({stores}, single);
            if (!isNoResult(single)) { results++; if (single.success) total += single.result; }
            continue;
          }
          // Lines are decoded on the first call (#774); a pack the converter did not write could still fail here.
          const stored = state.functions.read(name)!;
          const expanded = stored.ok ? instantiateFunction(stored.lines, input.value) : {success: false as const, error: stored.error};
          if (!Array.isArray(expanded)) {
            state.host?.functionFailure?.(name, 0, expanded.error);
            single = expanded; continue;
          }
          const numbers = stored.ok ? stored.numbers : undefined;
          let returned: Outcome | undefined;
          let ran = 0;
          for (const [index, line] of expanded.entries()) {
            const number = numbers?.[index] ?? index + 1;
            const result = yield {kind: "command", ir: line, depth: depth + 1, context, origin: {function: name, line: number}, stores: lineStores};
            ran += 1 + (result.calledCommands ?? 0);
            if (!result.success && !result.explicitReturn && !isNoResult(result)
                && result.error !== "condition failed" && result.error !== "no execution targets" && result.error !== "return fail") {
              state.host?.functionFailure?.(name, number, result.error, line.source);
            }
            const unsupported = !result.success && result.error.startsWith("unsupported");
            const unsupportedLine = state.host?.unsupportedLine;
            if (unsupported && !unsupportedLine) { returned = result; break; }
            // A failure returned by a called function was already reported at its own line.
            if (unsupportedLine && !result.success && (unsupported || result.error.startsWith(SKIPPED) && !result.explicitReturn)) {
              const error = result.error.startsWith(SKIPPED) ? result.error.slice(SKIPPED.length) : result.error;
              unsupportedLine(error, line.source, {function: name, line: number});
              if (result.returned) { returned = {...result, error: SKIPPED + error}; break; }
              continue;
            }
            if (result.returned) { returned = result; break; }
          }
          if (returned && !returned.success && returned.error.startsWith("unsupported")) { single = returned; break; }
          // A function that ends without `return` reports no result to its caller (#468).
          const result: Outcome = returned?.abandoned ? {...noResult(), abandoned: true} : returned ? (returned.success ? {success: true, result: returned.result, explicitReturn: true} : {success: false, error: returned.error, explicitReturn: true}) : noResult();
          single = result;
          commands += 1 + ran;
          if (returned && !returned.abandoned) { results++; if (result.success) total += result.result; }
          else if (legacy) total += ran;
        }
        // A tag of several functions succeeds with the sum when any returned, even by `return fail`; one function reports its own result.
        if (legacy && !(single && !single.success && single.error.startsWith("unsupported"))) {
          return nested ? {success: true, result: 0, stored: true, calledCommands: commands} : {success: true, result: total};
        }
        // Java 1.20.3 and later fail the call of a tag without functions, so the stores take 0 (#1666).
        outcome = !names.length ? fail("the function tag is empty") : !target.tag || names.length === 1 || (single && !single.success && single.error.startsWith("unsupported")) ? single ?? noResult()
          : results ? {success: true, result: total} : noResult();
      }
    }
  } else {
    const route = terminalRoute(ir);
    if (route.kind === "click" || route.kind === "nbtText") {
      const shown = resolveNbtText(state, ir, context);
      if ("error" in shown) return fail(`unsupported nbt text component: ${shown.error}`);
      return yield route.kind === "click" ? {kind: "click", ir: shown, context} : {kind: "native", command: shown.command!, context, source: ir.source};
    }
    if (route.kind === "targets") return yield* nativeTargetsRuntime.execute(state, ir, context);
    if (route.kind === "advancement") return yield* advancementRuntime.execute(state, route.command, context);
    const setting = route.kind === "world" ? gameRuleSetting(state, ir) : undefined;
    outcome = route.kind === "family" ? route.family.execute(state, ir, context)
      : route.kind === "rejected" ? fail(route.error)
      : (yield* executeWorldCommand(state, command, context, ir.source, irGrammarVersion(ir), irTextFormat(ir))) ?? fail("unsupported command");
    if (setting && outcome.success) outcome = setting;
  }
  return outcome;
}

function instantiateFunction(lines: CommandIR[], args: NbtCompound | undefined): CommandIR[] | Extract<ExecutionResult, {success: false}> {
  if (!lines.some(line => line.macro)) return lines;
  // Java instantiates all macro lines before the function can have side effects.
  const expanded: CommandIR[] = [];
  for (const line of lines) {
    const result = expandMacro(line, args);
    if (!result.ok) return {success: false, error: result.reason};
    if (result.ir !== line) setIrTextFormat(result.ir, irTextFormat(line));
    expanded.push(result.ir);
  }
  return expanded;
}
