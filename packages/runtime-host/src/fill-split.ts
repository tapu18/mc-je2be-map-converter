import { BEDROCK_BLOCK_LIMIT, type Position } from "@je2be/core/host";
import { world } from "@minecraft/server";
import type { Bounds } from "./block-writes.ts";

// Java runs a `fill` up to `max_block_modifications`; Bedrock stops at 32768 blocks, so a larger box runs in parts (#1016).

export const volume = ({from, to}: Bounds): number => from.reduce((product, n, axis) => product * (to[axis]! - n + 1), 1);

/** The box between two corners, in block coordinates with `from` as the lower corner. */
export function blockBox([a, b]: readonly [Position, Position]): Bounds {
  const [p, q] = [a, b].map(corner => corner.map(Math.floor)) as [Position, Position];
  return {from: p.map((n, axis) => Math.min(n, q[axis]!)) as Position, to: p.map((n, axis) => Math.max(n, q[axis]!)) as Position};
}

/** Disjoint boxes within Bedrock's limit that cover the box, by halving the longest side. */
export function splitBox(box: Bounds, limit = BEDROCK_BLOCK_LIMIT): Bounds[] {
  if (volume(box) <= limit) return [box];
  const sizes = box.from.map((n, axis) => box.to[axis]! - n + 1);
  const axis = sizes.indexOf(Math.max(...sizes));
  const middle = box.from[axis]! + Math.floor(sizes[axis]! / 2);
  const at = (corner: Position, n: number) => corner.map((value, i) => i === axis ? n : value) as Position;
  return [...splitBox({from: box.from, to: at(box.to, middle - 1)}, limit), ...splitBox({from: at(box.from, middle), to: box.to}, limit)];
}

/** The same BE `fill` on another box. */
export const fillBox = (command: string, {from, to}: Bounds): string => command.replace(/^fill (?:\S+ ){6}/, () => `fill ${from.join(" ")} ${to.join(" ")} `);

/** Whether every block of the box can be written. A part outside must not leave the other parts filled. */
export function writable(dimension: string, {from, to}: Bounds): boolean {
  const target = world.getDimension(dimension), {min, max} = target.heightRange;
  if (from[1] < min || to[1] >= max) return false;
  for (let x = from[0] >> 4; x <= to[0] >> 4; x++) for (let z = from[2] >> 4; z <= to[2] >> 4; z++) {
    if (!target.isChunkLoaded({x: x * 16, y: from[1], z: z * 16})) return false;
  }
  return true;
}
