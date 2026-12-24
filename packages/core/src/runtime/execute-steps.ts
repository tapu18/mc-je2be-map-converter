import { executeSummoner } from "../features/entity/execute-summon.ts";
import { isDisplayField } from "../features/entity/display-schema.ts";
import { countItems, itemConditionRejection } from "../features/item/command.ts";
import { blockStepRejection } from "../features/block_nbt/capability.ts";
import { editContainer, readBlockRoot } from "../features/block_nbt/registration.ts";
import type { ArgumentValue, TextFormat } from "../command/arguments.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../command/parser.ts";
import {
  anchoredPosition, dimensionId, dimensionScale, entityRelations, entityTarget, facingRotation, findEntity, hasBedrockDimension, inRange, resolvePosition, scoreHolder, selectEntities, selectRuntimeEntities,
  type ExecutionContext, type ExecutionHost, type Heightmap, type Position, type Rotation, type RuntimeEntity,
} from "./context.ts";
import { ambiguousBlock, blockCandidates, blockPosition, compareBlockRegions, namesBlock } from "./world.ts";
import { getNbtPath, matchesNbt } from "./nbt-path.ts";
import { setNbtPath } from "./nbt-mutation.ts";
import { isNoResult, UNKNOWN_FUNCTION, type Frame, type Outcome, type RuntimeState } from "./command.ts";
import type { ExecutionResult } from "./index.ts";
import type { NbtTag } from "../nbt/nbt.ts";
import { equipmentTargetRejection, frameWriteProblem, matchVirtualEntityPath, targetEntityType, unsupportedEntityCondition, unsupportedEntityWrite, writeVirtualEntity } from "../features/entity_nbt/virtual.ts";

type Store = (outcome: ExecutionResult) => void;
export interface ExecuteBranch {
  context: ExecutionContext;
  stores: readonly Store[];
  conditionOutcome?: ExecutionResult;
}

type StepResult = Iterable<ExecuteBranch> | (Extract<ExecutionResult, {success: false}> & {skipStores?: boolean});
type Modifier = (state: RuntimeState, branch: ExecuteBranch, depth: number, source: string, terminal: boolean) => Frame<StepResult>;
type Compile = (step: ExecuteStep, host?: ExecutionHost, textFormat?: TextFormat) => Modifier | undefined;
type Test = (state: RuntimeState, context: ExecutionContext, depth: number, source: string) => Frame<boolean | number | Extract<Outcome, {success: false}>>;

function condition(step: ExecuteStep, test: Test, terminalResult = false): Modifier {
  // A condition filters the branch it is given; the branch was charged where it was created (#681).
  return function* (state, branch, depth, source, terminal) {
    const matched = yield* test(state, branch.context, depth, source);
    const passed = typeof matched !== "object" && (matched !== false) === (step.kind === "if");
    const failure = typeof matched === "object" ? matched : {success: false, error: "condition failed"} as const;
    if (terminal && terminalResult) {
      const conditionOutcome: ExecutionResult = passed ? {success: true, result: typeof matched === "number" ? matched : 1} : failure;
      return [{...branch, conditionOutcome}];
    }
    // A failed redirect does not run a command or call its result consumer.
    return passed ? [branch] : {...failure, skipStores: terminalResult};
  };
}

/** A side-effect-free query supplies a success count only when the complete BE condition passes.
 * Keep the polarity in the native command: unloaded positions must fail `unless` too.
 * The source is also the key in the existing native-command table; no new pack format is needed.
 */
export function nativeBlockConditionSource(step: ExecuteStep, source: string): string {
  return `execute ${step.kind} ${source.slice(step.nodes[0]!.start, step.nodes.at(-1)!.end)}`;
}

function nativeBlockCondition(step: ExecuteStep): Modifier {
  return function* (_state, branch, _depth, source) {
    const result = yield {kind: "native", command: {name: "gamerule", nodes: []}, context: branch.context,
      source: nativeBlockConditionSource(step, source)};
    return result.success ? [branch] : {success: false, error: "condition failed", skipStores: true};
  };
}

/** Block conditions fall back to reading blocks: a terminal one, or one without a native delegate. */
const readsBlocks = (host: ExecutionHost | undefined): host is ExecutionHost =>
  !!host && (!!host.readBlockCandidates || typeof host.readBlock === "function");

function withNativeBlockCondition(step: ExecuteStep, host: ExecutionHost, fallback: Modifier): Modifier {
  if (!host.nativeBlockConditions) return fallback;
  const native = nativeBlockCondition(step);
  return function* (state, branch, depth, source, terminal) {
    // Terminal block conditions can supply a Java result count through the runtime.
    const useNative = !terminal && host.hasNativeBlockCondition?.(nativeBlockConditionSource(step, source)) !== false;
    return yield* (useNative ? native : fallback)(state, branch, depth, source, terminal);
  };
}

function select(node: ParsedNode | undefined, transform: (context: ExecutionContext, entity: RuntimeEntity) => ExecutionContext): Modifier | undefined {
  const target = entityTarget(node?.value);
  if (!target) return;
  // `@s` keeps the single branch it is given; every other selection charges one branch per selected entity (#681).
  const fansOut = target.kind !== "selector" || target.selector.variable !== "s";
  return function* (state, branch) {
    const entities = selectRuntimeEntities(state, branch.context, target);
    if (!Array.isArray(entities)) return entities;
    const branches: ExecuteBranch[] = [];
    for (const entity of entities) {
      if (fansOut) yield {kind: "branch"};
      branches.push({...branch, context: transform(branch.context, entity)});
    }
    return branches;
  };
}

function coordinates(node: ParsedNode | undefined, count: number): node is ParsedNode & {value: Extract<ArgumentValue, {kind: "coordinates"}>} {
  return node?.value?.kind === "coordinates" && node.value.coordinates.length === count;
}

const comparisons = new Map<string, (left: number, right: number) => boolean>([
  ["=", (left, right) => left === right],
  ["<", (left, right) => left < right],
  ["<=", (left, right) => left <= right],
  [">", (left, right) => left > right],
  [">=", (left, right) => left >= right],
]);
const unknownObjective = {success: false, error: "unknown objective"} as const;

/** Resolve at the modifier, before a store's command can change its selection. */
function scoreHolders(value: ArgumentValue, state: RuntimeState, context: ExecutionContext): string[] | Extract<ExecutionResult, {success: false}> {
  if (value.kind === "name") return value.value === "*" ? state.scores.trackedHolders() : [value.value];
  const target = entityTarget(value);
  if (!target || !state.host) return {success: false, error: "unsupported entity selection"};
  const entities = selectRuntimeEntities(state, context, target);
  return Array.isArray(entities) ? entities.map(scoreHolder) : entities;
}
function scoreHolderArgument(value: ArgumentValue | undefined, single = false): value is ArgumentValue {
  if (value?.kind === "name") return true;
  if (value?.kind !== "selector" || !entityTarget(value)) return false;
  if (!single || value.selector.variable === "s") return true;
  const limit = value.selector.arguments.find(arg => arg.key === "limit")?.value;
  return limit?.kind === "number" ? limit.value === 1 : ["p", "r", "n"].includes(value.selector.variable);
}
function singleScoreHolder(value: ArgumentValue, state: RuntimeState, context: ExecutionContext): string | Extract<ExecutionResult, {success: false}> {
  // Java parses `*` here but expands it only where several holders are allowed.
  if (value.kind === "name" && value.value === "*") return {success: false, error: "no execution targets"};
  const holders = scoreHolders(value, state, context);
  if (!Array.isArray(holders)) return holders;
  if (holders.length !== 1) return {success: false, error: holders.length ? "expected one score holder" : "no execution targets"};
  return holders[0]!;
}

const conditions = new Map<string, Compile>([
  ["items", step => {
    if (itemConditionRejection(step.nodes)) return;
    return condition(step, function* (state, context, _depth, source) {
      const result = countItems(state, context, source, step.nodes);
      if (!result.success) return result;
      return step.kind === "if" ? result.result || false : result.result > 0;
    }, true);
  }],
  ["predicate", step => {
    const value = step.nodes[1]?.value;
    if (value?.kind !== "resource" || value.tag) return;
    return condition(step, function* (state, context) {
      const result = state.predicates.evaluate(value.id, context, state.host);
      return typeof result === "string" ? {success: false, error: `unsupported predicate: ${result}`} : result;
    }, true);
  }],
  ["data", (step, host, textFormat) => {
    const [, kind, id, path] = step.nodes;
    if (kind?.name === "entity" && host && path?.value?.kind === "nbtPath") {
      const target = entityTarget(id?.value);
      const entityPath = path.value.path;
      if (!target || entityConditionRejection(step)) return;
      return condition(step, function* (state, context) {
        const entities = selectRuntimeEntities(state, context, target);
        if (!Array.isArray(entities)) return entities;
        if (entities.length !== 1) return {success: false, error: entities.length ? "only one entity is allowed" : "no entity was found"};
        const matches = matchVirtualEntityPath(state.host, entities[0]!, entityPath, textFormat);
        if (!matches.ok) return {success: false, error: matches.error};
        const count = matches.values.length;
        return step.kind === "if" ? count || false : count !== 0;
      }, true);
    }
    if (kind?.name === "block" && host?.readBlockNbt && coordinates(id, 3) && path?.value?.kind === "nbtPath") {
      const blockPath = path.value.path;
      if (blockStepRejection(step)) return;
      return condition(step, function* (state, context, _depth, source) {
        const root = readBlockRoot(state, context, id, source, true);
        if ("success" in root) return root;
        const count = getNbtPath(root, blockPath).length;
        return step.kind === "if" ? count || false : count !== 0;
      }, true);
    }
    if (kind?.name !== "storage" || id?.value?.kind !== "resource" || path?.value?.kind !== "nbtPath") return;
    const storageId = id.value.id, nbtPath = path.value.path;
    return condition(step, function* (state) {
      const count = getNbtPath(state.storage.get(storageId), nbtPath).length;
      return step.kind === "if" ? count || false : count !== 0;
    }, true);
  }],
  ["score", step => {
    const [, holder, objective, operator, arg, otherObjective] = step.nodes;
    if (!scoreHolderArgument(holder?.value, true) || objective?.value?.kind !== "word") return;
    const left = holder.value, leftObjective = objective.value.value;
    if (operator?.name === "matches" && arg?.value?.kind === "range") {
      const range = arg.value.range;
      return condition(step, function* (state, context) {
        const name = singleScoreHolder(left, state, context);
        if (typeof name !== "string") return name;
        if (!state.scores.objectives.has(leftObjective)) return unknownObjective;
        const value = state.scores.get(name, leftObjective);
        return value !== undefined && inRange(value, range);
      }, true);
    }
    const compare = comparisons.get(operator?.name ?? "");
    if (!compare || !scoreHolderArgument(arg?.value, true) || otherObjective?.value?.kind !== "word") return;
    const right = arg.value, rightObjective = otherObjective.value.value;
    return condition(step, function* (state, context) {
      const leftName = singleScoreHolder(left, state, context), rightName = singleScoreHolder(right, state, context);
      if (typeof leftName !== "string") return leftName;
      if (typeof rightName !== "string") return rightName;
      if (!state.scores.objectives.has(leftObjective) || !state.scores.objectives.has(rightObjective)) return unknownObjective;
      const lhs = state.scores.get(leftName, leftObjective), rhs = state.scores.get(rightName, rightObjective);
      return lhs !== undefined && rhs !== undefined && compare(lhs, rhs);
    }, true);
  }],
  ["function", step => {
    const node = step.nodes[1], target = node?.value;
    if (!node || target?.kind !== "resource") return;
    return condition(step, function* (state, context, depth, source) {
      const names = target.tag ? state.functionTags.get(target.id) : [target.id];
      if (!names || names.some(name => !state.functions.has(name))) return {success: false, error: UNKNOWN_FUNCTION};
      for (const id of names) {
        const ir = {source, context: [], command: {name: "function", nodes: [{...node, value: {...target, id, tag: false}}]}};
        const result = yield {kind: "command", ir, depth, context};
        if (!result.success && result.error.startsWith("unsupported")) return result;
        if (result.success && result.explicitReturn === true && result.result !== 0) return true;
        // Java drops the rest of the test with the function: no other function runs, and neither `if` nor `unless` goes on.
        if (result.abandoned) return {success: false, error: "condition failed"};
      }
      return false;
    });
  }],
  ["entity", (step, host) => {
    const target = entityTarget(step.nodes[1]?.value);
    if (!host || !target) return;
    return condition(step, function* (state, context) {
      const entities = selectRuntimeEntities(state, context, target);
      if (!Array.isArray(entities)) return entities;
      return entities.length || false;
    }, true);
  }],
  ["block", (step, host) => {
    const [, position, predicate] = step.nodes;
    const block = predicate?.value;
    if (!readsBlocks(host) || !coordinates(position, 3) || block?.kind !== "block") return;
    return withNativeBlockCondition(step, host, condition(step, function* (state, context, _depth, source) {
      const at = blockPosition(position, source, context, state.host);
      const ids = block.tag ? state.blockTags.get(block.id) : [block.id];
      if (!ids) return {success: false, error: `unsupported block tag: #${block.id}`};
      if (!block.nbt && block.bedrockPredicate && host.matchBlock) {
        return host.matchBlock(context.dimension, at, block.bedrockPredicate)
          ?? {success: false, error: "block position not loaded"};
      }
      const candidates = blockCandidates(host, context.dimension, at);
      if ("error" in candidates) return candidates;
      const matches = candidates.filter(actual => ids.some(id => namesBlock(id, actual))
        && Object.entries(block.states).every(([key, value]) => actual.states[key] === value));
      if (matches.length === 0) return false;
      if (matches.length !== candidates.length) return ambiguousBlock;
      if (!block.nbt) return true;
      const data = host.readBlockNbt?.(context.dimension, at, true) ?? matches[0]?.nbt;
      if (data && "success" in data) return data;
      return !!data && matchesNbt(data, block.nbt);
    }, true));
  }],
  ["dimension", step => {
    const dimension = step.nodes[1]?.value;
    if (dimension?.kind !== "resource" || dimension.tag) return;
    return condition(step, function* (_state, context) {
      return context.dimension === dimensionId(dimension.id);
    }, true);
  }],
  ["loaded", (step, host) => {
    const position = step.nodes[1];
    if (!host?.isLoaded || !coordinates(position, 3)) return;
    return condition(step, function* (_state, context, _depth, source) {
      return host.isLoaded!(context.dimension, blockPosition(position, source, context, host));
    }, true);
  }],
  ["biome", (step, host) => {
    const [, position, biome] = step.nodes;
    const target = biome?.value;
    if (!host?.readBiome || !coordinates(position, 3) || target?.kind !== "resource" || target.tag) return;
    return condition(step, function* (_state, context, _depth, source) {
      const actual = host.readBiome!(context.dimension, blockPosition(position, source, context, host));
      return actual === undefined ? {success: false, error: "biome position or Java biome mapping unavailable"} : actual === target.id;
    }, true);
  }],
  ["blocks", (step, host) => {
    const [, start, end, destination, mode] = step.nodes;
    if (!readsBlocks(host) || !coordinates(start, 3) || !coordinates(end, 3) || !coordinates(destination, 3)
      || (mode?.name !== "all" && mode?.name !== "masked")) return;
    return withNativeBlockCondition(step, host, condition(step, function* (_state, context, _depth, source) {
      return compareBlockRegions(host, context.dimension,
        blockPosition(start, source, context, host), blockPosition(end, source, context, host),
        blockPosition(destination, source, context, host), mode.name === "masked");
    }, true));
  }],
]);

function storeValue(success: boolean, outcome: ExecutionResult): number {
  return outcome.success ? (success ? 1 : outcome.result) : 0;
}

function numericStore(step: ExecuteStep) {
  const [mode, , , path, type, scale] = step.nodes;
  const convert = storedNumbers.get(type?.name ?? "");
  if (path?.value?.kind !== "nbtPath" || !convert || scale?.value?.kind !== "number") return;
  const multiplier = scale.value.value;
  return {path: path.value.path, value: (outcome: ExecutionResult) => convert(storeValue(mode?.name === "success", outcome) * multiplier)};
}

function reportStoreFailure(host: ExecutionHost, result: ExecutionResult) {
  if (!result.success && result.error !== "nothing changed") host.diagnostic?.(`execute store: ${result.error}`);
}

/** `execute in` a dimension BE does not have. The line fails before any host call receives the unknown ID (#656). */
export function executeDimensionRejection(step: ExecuteStep): string | undefined {
  const dimension = step.kind === "in" ? step.nodes[0]?.value : undefined;
  if (dimension?.kind === "resource" && !hasBedrockDimension(dimension.id)) return `unsupported dimension: ${dimensionId(dimension.id)}`;
}

/**
 * Dimensions BE does not have that a line names, through `return run`. `targets` are in `execute in` and fail the line;
 * `conditions` are in `execute if|unless dimension`, which still evaluates but never matches. Macro holes are skipped.
 */
export function customDimensions(ir: CommandIR): {targets: string[]; conditions: string[]} {
  const targets = new Set<string>(), conditions = new Set<string>();
  const holes = ir.macro?.arguments ?? [];
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) for (const step of line.context) {
    const condition = (step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "dimension";
    const node = condition ? step.nodes[1] : step.kind === "in" ? step.nodes[0] : undefined;
    if (node?.value?.kind !== "resource" || hasBedrockDimension(node.value.id)
      || holes.some(hole => hole.start < node.end && hole.end > node.start)) continue;
    (condition ? conditions : targets).add(dimensionId(node.value.id));
  }
  return {targets: [...targets], conditions: [...conditions]};
}

/**
 * `self` is the executor's Java type when the line names it (see {@link selfTypeAfter}). `open` marks nodes a macro value
 * can change; the target's type is not judged through them.
 */
export function entityConditionRejection(step: ExecuteStep, self?: string, open: (node: ParsedNode) => boolean = () => false): string | undefined {
  if ((step.kind !== "if" && step.kind !== "unless") || step.nodes[0]?.name !== "data" || step.nodes[1]?.name !== "entity") return;
  const path = step.nodes[3]?.value;
  if (path?.kind !== "nbtPath") return;
  const reason = unsupportedEntityCondition(path.path)
    ?? (step.nodes[2] && open(step.nodes[2]) ? undefined : equipmentTargetRejection(path.path, step.nodes[2]?.value, self));
  if (reason) return `unsupported entity NBT: ${reason}`;
}

/**
 * The executor's Java type after a step, as far as the line says (#1180): `as` and `if entity @s` with a type, `summon`.
 * `open` marks nodes a macro value can change.
 */
export function selfTypeAfter(step: ExecuteStep, self: string | undefined, open: (node: ParsedNode) => boolean = () => false): string | undefined {
  const [first, second] = step.nodes;
  if (step.kind === "as") return first && !open(first) ? targetEntityType(first.value, self) : undefined;
  if (step.kind === "summon") return first?.value?.kind === "resource" && !open(first) ? first.value.id : undefined;
  if (step.kind === "on") return undefined;
  const narrows = step.kind === "if" && first?.name === "entity" && second?.value?.kind === "selector" && second.value.selector.variable === "s" && !open(second);
  return narrows ? targetEntityType(second.value, self) : self;
}

const scalarFields = new Set(["Age", "Fire", "Health", "Invisible", "Invulnerable", "NoAI", "NoGravity", "PickupDelay"]);

export function entityStorePathRejection(step: ExecuteStep): string | undefined {
  if (step.kind !== "store" || step.nodes[1]?.name !== "entity") return;
  const path = step.nodes[3]?.value;
  if (path?.kind !== "nbtPath") return;
  const first = path.path[0];
  // A number can replace neither a whole vector, a whole stack nor the whole custom data.
  const reason = unsupportedEntityWrite(path.path) ?? frameWriteProblem(path.path, false, targetEntityType(step.nodes[2]?.value)) ?? (first?.kind !== "key" || (
    !isDisplayField(first.key) && !scalarFields.has(first.key) && (!["Pos", "Rotation", "Motion", "data", "Item"].includes(first.key) || path.path.length === 1)
  ) ? "numeric stores need a vector component, a numeric field or a path inside data" : undefined);
  if (reason) return `unsupported entity NBT: ${reason}`;
}

const stores = new Map<string, Compile>([
  ["score", step => {
    const [mode, , holder, objective] = step.nodes;
    if (!scoreHolderArgument(holder?.value) || objective?.value?.kind !== "word") return;
    const target = holder.value, key = objective.value.value;
    return function* (state, branch) {
      if (!state.scores.objectives.has(key)) return unknownObjective;
      const names = scoreHolders(target, state, branch.context);
      if (!Array.isArray(names)) return names;
      if (!names.length) return {success: false, error: "no execution targets"};
      const store: Store = outcome => {
        for (const name of names) state.scores.set(name, key, storeValue(mode?.name === "success", outcome));
      };
      return [{...branch, stores: [...branch.stores, store]}];
    };
  }],
  ["bossbar", step => {
    const [mode, , target, field] = step.nodes;
    if (target?.value?.kind !== "resource" || field?.name !== "value" && field?.name !== "max") return;
    const {id} = target.value, key = field.name;
    return function* (state, branch) {
      const bar = state.bossbars.get(id);
      if (!bar) return {success: false, error: "unknown bossbar"};
      // Unlike `bossbar set`, a store writes any number, also a maximum below 1.
      const store: Store = outcome => state.bossbars.update(id, bar, {[key]: storeValue(mode?.name === "success", outcome)});
      return [{...branch, stores: [...branch.stores, store]}];
    };
  }],
  ["storage", step => {
    const id = step.nodes[2]?.value;
    const store = numericStore(step);
    if (id?.kind !== "resource" || !store) return;
    return function* (state, branch) {
      const apply: Store = outcome => { setNbtPath(state.storage.writable(id.id), store.path, store.value(outcome)); };
      return [{...branch, stores: [...branch.stores, apply]}];
    };
  }],
  ["entity", (step, host, textFormat) => {
    if (!host?.writeEntityTransform) return;
    const target = entityTarget(step.nodes[2]?.value);
    const store = numericStore(step);
    if (!target || !store) return;
    return function* (state, branch) {
      const entities = selectEntities(host, branch.context, target, state.scores, state.advancements, false, state.predicates, state.entityTypeTags);
      if (!Array.isArray(entities)) return entities;
      if (entities.length !== 1) return {success: false, error: entities.length ? "only one entity is allowed" : "no entity was found"};
      const id = entities[0]!.id;
      const apply: Store = outcome => {
        // The command can have moved, rotated, or removed the target since the store was registered.
        const entity = findEntity(host, id);
        if (entity) reportStoreFailure(host, writeVirtualEntity(host, entity, [{path: store.path, value: store.value(outcome)}], false, textFormat));
      };
      return [{...branch, stores: [...branch.stores, apply]}];
    };
  }],
  ["block", (step, host, textFormat) => {
    const position = step.nodes[2];
    const store = numericStore(step);
    if (!host?.blockNbtStore || !host.editBlockNbt || !coordinates(position, 3) || !store || blockStepRejection(step)) return;
    const waxed = store.path[0]?.kind === "key" && store.path[0].key === "is_waxed";
    return function* (state, branch, _depth, source) {
      const {dimension} = branch.context;
      const target = blockPosition(position, source, branch.context, host);
      if (!waxed) {
        // Java binds the block entity first and fails the line without one. A path that then matches nothing is ignored.
        const root = readBlockRoot(state, branch.context, position, source);
        if ("success" in root) return root;
        const apply: Store = outcome => reportStoreFailure(host, editContainer(host, dimension, target, edited =>
          setNbtPath(edited, store.path, store.value(outcome)) ? {success: true, result: 1} : {success: false, error: "nothing changed"}, textFormat ?? "snbt", store.path));
        return [{...branch, stores: [...branch.stores, apply]}];
      }
      const write = host.blockNbtStore!(dimension, target, store.path);
      if (typeof write !== "function") return write;
      const apply: Store = outcome => reportStoreFailure(host, write(store.value(outcome)));
      return [{...branch, stores: [...branch.stores, apply]}];
    };
  }],
]);

// Java's casts of the scaled double: narrowing to int saturates, then byte and short wrap.
const saturatedInt = (value: number) => Math.max(-2147483648, Math.min(2147483647, Math.trunc(value))) || 0;
const saturatedLong = (value: number) => value >= 2 ** 63 ? (1n << 63n) - 1n
  : value <= -(2 ** 63) ? -(1n << 63n)
    : BigInt(Math.trunc(value) || 0);
const storedNumbers = new Map<string, (value: number) => NbtTag>([
  ["byte", value => ({type: "byte", value: (saturatedInt(value) << 24) >> 24})],
  ["short", value => ({type: "short", value: (saturatedInt(value) << 16) >> 16})],
  ["int", value => ({type: "int", value: saturatedInt(value)})],
  ["long", value => ({type: "long", value: saturatedLong(value)})],
  ["float", value => ({type: "float", value: Math.fround(value)})],
  ["double", value => ({type: "double", value})],
]);

const compileCondition: Compile = (step, host, textFormat) => conditions.get(step.nodes[0]?.name ?? "")?.(step, host, textFormat);

const modifiers = new Map<string, Compile>([
  ["if", compileCondition],
  ["unless", compileCondition],
  ["store", (step, host, textFormat) => {
    const [mode, kind] = step.nodes;
    if (mode?.name === "result" || mode?.name === "success") return stores.get(kind?.name ?? "")?.(step, host, textFormat);
  }],
  ["as", (step, host) => host && select(step.nodes[0], (context, entity) => ({...context, executor: entity.id}))],
  ["on", (step, host) => {
    const relation = entityRelations.find(name => name === step.nodes[0]?.name);
    if (!relation || !host?.relatedEntities) return;
    return function* (_state, branch) {
      const {executor} = branch.context;
      const branches: ExecuteBranch[] = [];
      if (executor === undefined) return branches;
      const related = host.relatedEntities!(executor, relation);
      if (!related) return {success: false, error: `unsupported execute on ${relation} (stable Script API)`};
      for (const id of related) {
        yield {kind: "branch"};
        branches.push({...branch, context: {...branch.context, executor: id}});
      }
      return branches;
    };
  }],
  ["summon", (step, host) => {
    const summon = executeSummoner(step, host);
    return summon && function* (_state, branch) {
      const result = summon(branch.context);
      if (!result.success) return result;
      if (result.entity === undefined) return {success: false, error: "the summoned entity is unavailable"};
      return [{...branch, context: {...branch.context, executor: result.entity}}];
    };
  }],
  ["at", (step, host) => host && select(step.nodes[0], (context, entity) => ({
    ...context, position: entity.position, rotation: entity.rotation, dimension: dimensionId(entity.dimension),
  }))],
  ["align", step => {
    const axes = step.nodes[0]?.value;
    if (axes?.kind !== "word") return;
    return function* (_state, branch) {
      const position = branch.context.position.map((value, axis) => axes.value.includes("xyz"[axis]!) ? Math.floor(value) : value) as Position;
      return [{...branch, context: {...branch.context, position}}];
    };
  }],
  ["positioned", (step, host) => {
    const [node, argument] = step.nodes;
    if (node?.name === "as") return host && select(argument, (context, entity) => ({...context, position: entity.position}));
    if (node?.name === "over") {
      const heightmap = argument?.value;
      if (!host?.heightmapY || heightmap?.kind !== "word") return;
      return function* (_state, branch) {
        const [x, , z] = branch.context.position;
        const y = host.heightmapY!(branch.context.dimension, Math.floor(x), Math.floor(z), heightmap.value as Heightmap);
        if (y === undefined) return {success: false, error: "block position not loaded"};
        return [{...branch, context: {...branch.context, position: [x, y, z]}}];
      };
    }
    if (!coordinates(node, 3)) return;
    return function* (state, branch, _depth, source) {
      const position = resolvePosition(node, source, branch.context, state.host);
      return [{...branch, context: {...branch.context, position, anchor: "feet"}}];
    };
  }],
  ["rotated", (step, host) => {
    const [node, target] = step.nodes;
    if (node?.name === "as") return host && select(target, (context, entity) => ({...context, rotation: entity.rotation}));
    if (!coordinates(node, 2)) return;
    return function* (_state, branch) {
      const rotation = node.value.coordinates.map((coordinate, i) => coordinate.value + (coordinate.kind === "relative" ? branch.context.rotation[i]! : 0)) as Rotation;
      return [{...branch, context: {...branch.context, rotation}}];
    };
  }],
  ["facing", (step, host) => {
    const [node, target, anchor] = step.nodes;
    if (node?.name === "entity") {
      if (!host || anchor?.value?.kind !== "word" || (anchor.value.value !== "eyes" && anchor.value.value !== "feet")) return;
      const eyes = anchor.value.value === "eyes";
      return select(target, (context, entity) => {
        const [x, y, z] = entity.position;
        const rotation = facingRotation(anchoredPosition(context, host), [x, eyes ? y + entity.eyeHeight : y, z]);
        return {...context, rotation};
      });
    }
    if (!coordinates(node, 3)) return;
    return function* (state, branch, _depth, source) {
      const context = branch.context;
      const rotation = facingRotation(anchoredPosition(context, state.host), resolvePosition(node, source, context, state.host));
      return [{...branch, context: {...context, rotation}}];
    };
  }],
  ["anchored", step => {
    const node = step.nodes[0]?.value;
    if (node?.kind !== "word" || (node.value !== "eyes" && node.value !== "feet")) return;
    const anchor = node.value;
    return function* (_state, branch) {
      return [{...branch, context: {...branch.context, anchor}}];
    };
  }],
  ["in", step => {
    const node = step.nodes[0]?.value;
    if (node?.kind !== "resource" || node.tag) return;
    const dimension = dimensionId(node.id);
    return function* (_state, branch) {
      const scale = dimensionScale(branch.context.dimension) / dimensionScale(dimension);
      const [x, y, z] = branch.context.position;
      return [{...branch, context: {...branch.context, dimension, position: [x * scale, y, z * scale]}}];
    };
  }],
]);

export function compileModifier(step: ExecuteStep, host?: ExecutionHost, textFormat?: TextFormat): Modifier | undefined {
  return modifiers.get(step.kind)?.(step, host, textFormat);
}

export function applyStores(branch: ExecuteBranch, outcome: Outcome): void {
  if (isNoResult(outcome) || outcome.abandoned) return;
  for (let i = branch.stores.length - 1; i >= 0; i--) branch.stores[i]!(outcome);
}
