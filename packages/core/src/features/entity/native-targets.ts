// nbt= などを含み BE に書けないセレクタの tag・effect・tp・tellraw（#608・#948）。対象はランタイムで選び、1体ずつ `@s` として BE に委譲する。
import type { ArgumentValue, Coordinate } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { rewriteRuntimeNative } from "../../command/runtime-native.ts";
import { watchEffectGive } from "../effect/give-result.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import type { Frame, RuntimeState } from "../../runtime/command.ts";
import { dimensionId, entityTarget, findEntity, resolvePosition, selectRuntimeEntities, type ExecutionContext, type Position, type Rotation, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { profileText } from "../text/components.ts";
import { facedPoint, resolveAngles, selectOne, storedRotation, turnToward } from "./rotate.ts";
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
  /** `tp … facing entity <entity>`: each target turns toward it after moving. */
  faced?: Target;
  /** Build the delegate and the context it runs in. Coordinates are resolved from the original source. */
  delegate(state: RuntimeState, context: ExecutionContext, faced?: Faced): Prepared;
};
type Faced = Pick<RuntimeEntity, "id" | "position" | "eyeHeight">;
type Prepared = {
  context: ExecutionContext;
  /** The command for one entity, and the rotation it gives the entity. */
  build(executor: string): {delegate: Delegate; rotation?: Rotation};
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

/** Java resolves these components from the command's source, not from the player who reads them. */
const sourceComponents = ["selector", "score", "nbt"] as const;

/**
 * `tag`, `effect` and `tellraw`: the same command with `@s` as its target. `tag … list` reports one union over all
 * targets, and a text that names entities would be resolved from each target instead of the source.
 */
function planSimple(command: Command, source: string): Plan | undefined {
  const targets = argument(command.nodes, "targets");
  if (!targets || !needsRuntimeSelection(targets.value) || command.nodes.some(node => node.kind === "literal" && node.name === "list")) return;
  const target = entityTarget(targets.value);
  if (!target) return;
  if (command.nodes.some(({value}) => value?.kind === "text" && sourceComponents.some(kind => profileText(value.value).kinds.has(kind)))) return;
  const delegate = assemble(command.name, command.nodes.map(node => node === targets
    ? {part: {...node, value: self}, text: "@s"} : {part: node, text: source.slice(node.start, node.end)}));
  // The delegate must itself be a BE command, e.g. the effect must exist in BE. `tp` only uses forms BE has.
  const {status} = rewriteRuntimeNative(delegate.command, delegate.source);
  if (status !== "rewritten" && status !== "unchanged") return;
  return {targets: target, delegate: (_state, context) => ({context, build: () => ({delegate})})};
}

const here = {kind: "coordinates", coordinates: [0, 0, 0].map((value): Coordinate => ({kind: "relative", value}))} as ArgumentValue;
// Always with a decimal point: an integer X/Z token would be moved to the block center.
const decimals = (values: readonly number[]) => values.map(value => value.toFixed(6)).join(" ");

/**
 * `tp`: Java resolves the destination once, from the command's source. The delegate runs at the resolved position, so
 * neither the changed executor nor an already moved target can affect it. The rotation is always given as angles: BE's
 * `facing` has no eyes form, and the angles are also written to entities whose pitch BE does not keep (#948).
 */
function planTeleport(command: Command, source: string): Plan | undefined {
  const {nodes} = command;
  const [targets, destination, location, rotation, facing, facingEntity, facingAnchor] =
    ["targets", "destination", "location", "rotation", "facingLocation", "facingEntity", "facingAnchor"].map(name => argument(nodes, name));
  const eyes = facingAnchor?.value?.kind === "word" && facingAnchor.value.value === "eyes";
  if (!eyes && ![targets, destination, facingEntity].some(node => needsRuntimeSelection(node?.value))) return;
  const [target, goal, faced] = [targets, destination, facingEntity].map(node => node && entityTarget(node.value));
  if ((targets && !target) || (destination && !goal) || (facingEntity && !faced) || !destination === !location) return;
  const build = (angles?: Rotation) => assemble(command.name, [
    {part: {kind: "argument", name: "targets", parser: "minecraft:entity", start: 0, end: 0, value: self}, text: "@s"},
    {part: {kind: "argument", name: "location", parser: "minecraft:vec3", start: 0, end: 0, value: here}, text: "~ ~ ~"},
    ...(angles ? [{part: {kind: "argument" as const, name: "rotation", parser: "minecraft:rotation", start: 0, end: 0}, text: decimals(angles)}] : []),
  ]);
  return {
    ...(target && {targets: target}), ...(goal && {destination: goal}), ...(faced && {faced}),
    delegate(state, context, faced) {
      const turned = (rotation: Rotation) => ({delegate: build(rotation), rotation});
      if (!location) return {context, build: () => turned(storedRotation(context.rotation))};
      const position = resolvePosition(location, source, context, state.host);
      const point = facing && resolvePosition(facing, source, context, state.host);
      const angles = resolveAngles(rotation, context);
      return {context: {...context, position}, build(executor) {
        if (angles) return turned(storedRotation(angles));
        if (!point && !faced) return {delegate: build()};
        const eyeHeight = context.anchor === "eyes" ? findEntity(state.host, executor)?.eyeHeight ?? 0 : 0;
        // An entity told to face itself, or one that moved earlier in this command, is at the destination.
        if (faced?.id === executor) faced.position = [...position];
        return turned(turnToward(context, {position, eyeHeight}, faced ? facedPoint(nodes, faced) : point!));
      }};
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
  if (["tag", "effect", "tellraw"].includes(command.name)) plan = planSimple(command, ir.source);
  else if (command.name === "tp" || command.name === "teleport") plan = planTeleport(command, ir.source);
  plans.set(command, {plan});
  return plan;
}

const none: ExecutionResult = {success: false, error: "no entity was found"};

/**
 * Java counts the entities a `tag` or `effect` changed, or the targets a `tp` moved or a `tellraw` reached, and fails for zero. Each delegate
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
      const goal = selectOne(state, context, plan.destination);
      if ("success" in goal) return goal;
      source = {...context, position: [...goal.position], rotation: [...goal.rotation], dimension: dimensionId(goal.dimension)};
    }
    let faced: Faced | undefined;
    if (plan.faced) {
      const found = selectOne(state, context, plan.faced);
      if ("success" in found) return found;
      // Read now: the entity can be one of the targets.
      faced = {id: found.id, position: [...found.position], eyeHeight: found.eyeHeight};
    }
    const prepared = plan.delegate(state, source, faced);
    let total = 0;
    let last: ExecutionResult = none;
    for (const executor of ids) {
      const {delegate, rotation} = prepared.build(executor);
      const request = {kind: "native" as const, ...delegate, context: {...prepared.context, executor}};
      const settle = watchEffectGive(state, request.command, ir.source, request.context);
      last = yield request;
      if (settle) last = settle(last);
      if (last.success) {
        total += last.result;
        // BE drops the pitch that `tp` gives an armor stand or a display; the host holds it (#584, #640).
        if (rotation && findEntity(state.host, executor)?.type !== "minecraft:player") state.host?.writeEntityTransform?.(executor, {rotation});
      }
    }
    return total ? {success: true, result: total} : last;
  },
};
