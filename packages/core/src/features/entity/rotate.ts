// `rotate`（#948）。BE に命令がないため、向きを計算してホストに書く。
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, facingRotation, resolvePosition, selectRuntimeEntities, type ExecutionContext, type Position, type Rotation, type RuntimeEntity } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";

const argument = (nodes: readonly ParsedNode[], name: string) => nodes.find(node => node.kind === "argument" && node.name === name);
const raised = ([x, y, z]: Position, height: number): Position => [x, y + height, z];

/** `<yaw> <pitch>` of `tp` and `rotate`. Relative angles start from the command's source, not from the entity. */
export function resolveAngles(node: ParsedNode | undefined, context: ExecutionContext): Rotation | undefined {
  return node?.value?.kind === "coordinates" ? node.value.coordinates.map((angle, axis) =>
    angle.kind === "relative" ? context.rotation[axis]! + angle.value : angle.value) as Rotation : undefined;
}

/** Where `facing entity <entity> [feet|eyes]` looks. Feet is the default. */
export function facedPoint(nodes: readonly ParsedNode[], faced: Pick<RuntimeEntity, "position" | "eyeHeight">): Position {
  const anchor = argument(nodes, "facingAnchor")?.value;
  return anchor?.kind === "word" && anchor.value === "eyes" ? raised(faced.position, faced.eyeHeight) : [...faced.position];
}

/** Java turns an entity from its own feet or eyes, as `execute anchored` says, whatever the source's position is. */
export const turnToward = (context: ExecutionContext, entity: Pick<RuntimeEntity, "position" | "eyeHeight">, point: Position): Rotation =>
  facingRotation(context.anchor === "eyes" ? raised(entity.position, entity.eyeHeight) : entity.position, point);

/** The first entity a single-entity argument selects. */
export function selectOne(state: RuntimeState, context: ExecutionContext, target: NonNullable<ReturnType<typeof entityTarget>>): RuntimeEntity | Extract<ExecutionResult, {success: false}> {
  const found = selectRuntimeEntities(state, context, target);
  return Array.isArray(found) ? found[0] ?? {success: false, error: "no entity was found"} : found;
}

function readRotate(ir: CommandIR) {
  const command = ir.command;
  if (command?.name !== "rotate") return;
  const [targetNode, rotation, location, facingNode] = ["target", "rotation", "facingLocation", "facingEntity"].map(name => argument(command.nodes, name));
  const target = entityTarget(targetNode?.value), faced = entityTarget(facingNode?.value);
  if (!target || (facingNode && !faced) || !(rotation ?? location ?? faced)) return;
  return {nodes: command.nodes, target, rotation, location, faced};
}

export const rotateRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    const runtime = input.status === "parsed" && readRotate(input.ir) !== undefined;
    return {status: runtime ? "runtime" : "unsupported", reason: "rotate", warnings: [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const line = readRotate(ir);
    if (!line) return {success: false, error: "not a runtime rotate"};
    const write = state.host?.writeEntityTransform;
    if (!write) return {success: false, error: "unsupported rotate: host cannot update transforms"};
    const entity = selectOne(state, context, line.target);
    if ("success" in entity) return entity;
    let angles = resolveAngles(line.rotation, context);
    if (!angles) {
      const faced = line.faced && selectOne(state, context, line.faced);
      if (faced && "success" in faced) return faced;
      const point = faced ? facedPoint(line.nodes, faced) : resolvePosition(line.location!, ir.source, context, state.host);
      angles = turnToward(context, entity, point);
    }
    return write(entity.id, {rotation: storedRotation(angles)});
  },
};

/** Java keeps the yaw as given and the pitch within a quarter turn. */
export const storedRotation = ([yaw, pitch]: Rotation): Rotation => [yaw, Math.max(-90, Math.min(90, pitch % 360))];
