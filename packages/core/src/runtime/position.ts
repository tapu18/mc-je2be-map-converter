import type { ArgumentValue, Coordinate, Range } from "../command/arguments.ts";
import type { ParsedNode } from "../command/parser.ts";
import { findEntity, type ExecutionContext, type ExecutionHost, type Position, type Rotation } from "./execution-host.ts";

/**
 * The server's execution source, used by `minecraft:load`, `minecraft:tick` and `schedule` functions. Java puts it at the
 * current world spawn with rotation 0 0, whatever rotation the spawn has (#800).
 */
export function defaultExecutionContext(host?: ExecutionHost): ExecutionContext {
  return {position: host?.worldSpawn?.() ?? [0, 0, 0], rotation: [0, 0], anchor: "feet", dimension: "minecraft:overworld"};
}

export function dimensionId(id: string): string {
  return id === "nether" || id === "minecraft:nether" ? "minecraft:the_nether" : id.includes(":") ? id : `minecraft:${id}`;
}

const bedrockDimensions: ReadonlySet<string> = new Set(["minecraft:overworld", "minecraft:the_nether", "minecraft:the_end"]);
/** BE has only the three vanilla dimensions; a Java data pack can define more (#656). */
export const hasBedrockDimension = (id: string): boolean => bedrockDimensions.has(dimensionId(id));

export function dimensionScale(id: string): number {
  return dimensionId(id) === "minecraft:the_nether" ? 8 : 1;
}

export function anchoredPosition(context: ExecutionContext, host?: ExecutionHost): Position {
  const [x, y, z] = context.position;
  const executor = context.anchor === "eyes" && context.executor !== undefined
    ? findEntity(host, context.executor) : undefined;
  return [x, y + (executor?.eyeHeight ?? 0), z];
}

const radians = Math.PI / 180;

export function resolvePosition(node: ParsedNode, source: string, context: ExecutionContext, host?: ExecutionHost): Position {
  const coordinates = (node.value as Extract<ArgumentValue, {kind: "coordinates"}>).coordinates;
  const [x, y, z] = coordinates as [Coordinate, Coordinate, Coordinate];
  if (x.kind === "local") {
    const [yaw, pitch] = context.rotation.map(angle => angle * radians) as Rotation;
    const origin = anchoredPosition(context, host);
    const forward = [-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const up = [-Math.sin(yaw) * Math.sin(pitch), Math.cos(pitch), Math.cos(yaw) * Math.sin(pitch)];
    const left = [Math.cos(yaw), 0, Math.sin(yaw)];
    return origin.map((value, i) => value + forward[i]! * z.value + up[i]! * y.value + left[i]! * x.value) as Position;
  }
  // Java centers absolute vec3 X/Z tokens that have no decimal point.
  const tokens = source.slice(node.start, node.end).split(" ");
  return coordinates.map((coordinate, i) => coordinate.kind === "relative"
    ? context.position[i]! + coordinate.value
    : coordinate.value + (node.parser === "minecraft:vec3" && i !== 1 && /^-?\d+$/.test(tokens[i] ?? "") ? 0.5 : 0)) as Position;
}

export function facingRotation(from: Position, to: Position): Rotation {
  const [x, y, z] = to.map((value, i) => value - from[i]!) as Position;
  const yaw = Math.atan2(z, x) / radians - 90;
  return [((yaw + 180) % 360 + 360) % 360 - 180, -Math.atan2(y, Math.hypot(x, z)) / radians];
}

export function inRange(value: number, range: Range): boolean {
  return (range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max);
}
