// nbt= などを含み BE に書けないセレクタの tag・effect・tp（#608）。対象はランタイムで選び、1体ずつ `@s` として BE に委譲する。
import type { ArgumentValue, Coordinate } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { rewriteRuntimeNative } from "../../command/runtime-native.ts";
import { watchEffectGive } from "../effect/give-result.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { Frame, RuntimeState } from "../../runtime/command.ts";
import { dimensionId, entityTarget, resolvePosition, selectRuntimeEntities, type ExecutionContext, type Position, type Rotation } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { needsRuntimeSelection } from "./runtime-selector.ts";

type Command = NonNullable<CommandIR["command"]>;
type Target = NonNullable<ReturnType<typeof entityTarget>>;
/** A command for one entity, which is its executor. */
type Delegate = {command: Command; source: string};
type Plan = {
  /** Absent for `tp <destination>`, which moves the executor. */
  targets?: Target;
  /** `tp … <entity>`: its position, rotation and dimension are read before any target moves. */
  destination?: Target;
  /** Build the delegate and the context it runs in. Coordinates are resolved from the original source. */
  delegate(state: RuntimeState, context: ExecutionContext): {delegate: Delegate; context: ExecutionContext};
};

const self: ArgumentValue = {kind: "selector", selector: {variable: "s", arguments: []}};
const argument = (nodes: readonly ParsedNode[], name: string) => nodes.find(node => node.kind === "argument" && node.name === name);

/** Assemble a command from the given words, with offsets into its own text. */
function assemble(name: string, words: readonly {part: ParsedNode; text: string}[]): Delegate {
  let source = name;
  const nodes = words.map(({part, text}) => {
    const start = source.length + 1;
    source += ` ${text}`;
    return {...part, start, end: source.length};
  });
  return {source, command: {name, nodes}};
}

/** `tag` and `effect`: the same command with `@s` as its target. `tag … list` reports one union over all targets. */
function planSimple(command: Command, source: string): Plan | undefined {
  const targets = argument(command.nodes, "targets");
  if (!targets || !needsRuntimeSelection(targets.value) || command.nodes.some(node => node.kind === "literal" && node.name === "list")) return;
  const target = entityTarget(targets.value);
  if (!target) return;
  const delegate = assemble(command.name, command.nodes.map(node => node === targets
    ? {part: {...node, value: self}, text: "@s"} : {part: node, text: source.slice(node.start, node.end)}));
  // The delegate must itself be a BE command, e.g. the effect must exist in BE. `tp` only uses forms BE has.
  const {status} = rewriteRuntimeNative(delegate.command, delegate.source);
  if (status !== "rewritten" && status !== "unchanged") return;
  return {targets: target, delegate: (_state, context) => ({delegate, context})};
}

const here = {kind: "coordinates", coordinates: [0, 0, 0].map((value): Coordinate => ({kind: "relative", value}))} as ArgumentValue;
// Always with a decimal point: an integer X/Z token would be moved to the block center.
const decimals = (values: readonly number[]) => values.map(value => value.toFixed(6)).join(" ");

/**
 * `tp`: Java resolves the destination once, from the command's source. The delegate runs at the resolved position, so
 * neither the changed executor nor an already moved target can affect it. `facing entity` is left out.
 */
function planTeleport(command: Command, source: string): Plan | undefined {
  const {nodes} = command;
  const [targets, destination, location, rotation, facing] =
    ["targets", "destination", "location", "rotation", "facingLocation"].map(name => argument(nodes, name));
  if (![targets, destination].some(node => needsRuntimeSelection(node?.value)) || argument(nodes, "facingEntity")) return;
  const target = targets && entityTarget(targets.value), goal = destination && entityTarget(destination.value);
  if ((targets && !target) || (destination && !goal) || !destination === !location) return;
  const build = (angles?: Rotation, look?: Position) => assemble(command.name, [
    {part: {kind: "argument", name: "targets", parser: "minecraft:entity", start: 0, end: 0, value: self}, text: "@s"},
    {part: {kind: "argument", name: "location", parser: "minecraft:vec3", start: 0, end: 0, value: here}, text: "~ ~ ~"},
    ...(angles ? [{part: {kind: "argument" as const, name: "rotation", parser: "minecraft:rotation", start: 0, end: 0}, text: decimals(angles)}] : []),
    ...(look ? [{part: {kind: "literal" as const, name: "facing", start: 0, end: 0}, text: "facing"},
      {part: {kind: "argument" as const, name: "facingLocation", parser: "minecraft:vec3", start: 0, end: 0}, text: decimals(look)}] : []),
  ]);
  return {
    ...(target && {targets: target}), ...(goal && {destination: goal}),
    delegate(state, context) {
      if (!location) return {delegate: build(context.rotation), context};
      const position = resolvePosition(location, source, context, state.host);
      const look = facing && resolvePosition(facing, source, context, state.host);
      // Java writes a rotation as `<yaw> <pitch>`; relative angles start from the command's source.
      const angles = rotation?.value?.kind === "coordinates" ? rotation.value.coordinates.map((angle, axis) =>
        angle.kind === "relative" ? context.rotation[axis]! + angle.value : angle.value) as Rotation : undefined;
      return {delegate: build(angles, look), context: {...context, position}};
    },
  };
}

const plans = new WeakMap<Command, {plan: Plan | undefined}>();
function readPlan(ir: CommandIR): Plan | undefined {
  const command = ir.command;
  if (!command) return;
  const cached = plans.get(command);
  if (cached) return cached.plan;
  let plan: Plan | undefined;
  if (command.name === "tag" || command.name === "effect") plan = planSimple(command, ir.source);
  else if (command.name === "tp" || command.name === "teleport") plan = planTeleport(command, ir.source);
  plans.set(command, {plan});
  return plan;
}

const none: ExecutionResult = {success: false, error: "no entity was found"};

/**
 * Java counts the entities a `tag` or `effect` changed, or the targets a `tp` moved, and fails for zero. Each delegate
 * reports that for one entity.
 */
export const nativeTargetsRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const runtime = input.status === "parsed" && readPlan(input.ir) !== undefined;
    return {status: runtime ? "runtime" : "unsupported", reason: "BE command with a runtime selector", warnings: [], requiredContext: []};
  },
  *execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): Frame<ExecutionResult> {
    const plan = readPlan(ir);
    if (!plan) return {success: false, error: "not a command with a runtime selector"};
    const entities = plan.targets ? selectRuntimeEntities(state, context, plan.targets) : undefined;
    if (entities && !Array.isArray(entities)) return entities;
    const ids = entities ? entities.map(entity => entity.id) : context.executor === undefined ? [] : [context.executor];
    if (!ids.length) return none;
    let source = context;
    if (plan.destination) {
      const found = selectRuntimeEntities(state, context, plan.destination);
      if (!Array.isArray(found)) return found;
      const goal = found[0];
      if (!goal) return none;
      source = {...context, position: [...goal.position], rotation: [...goal.rotation], dimension: dimensionId(goal.dimension)};
    }
    const prepared = plan.delegate(state, source);
    let total = 0;
    let last: ExecutionResult = none;
    for (const executor of ids) {
      const request = {kind: "native" as const, ...prepared.delegate, context: {...prepared.context, executor}};
      const settle = watchEffectGive(state, request.command, ir.source, request.context);
      last = yield request;
      if (settle) last = settle(last);
      if (last.success) total += last.result;
    }
    return total ? {success: true, result: total} : last;
  },
};
