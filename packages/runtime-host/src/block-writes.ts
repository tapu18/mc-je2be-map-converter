import { world } from "@minecraft/server";
import type { Position } from "@je2be/core/host";

// Where a delegated Bedrock command writes blocks (#1077, #1031). The pack's own block data there is out of date afterwards.

export type Bounds = {from: Position; to: Position};
/** Block coordinates of a Bedrock command: absolute or `~` from the origin. */
export function position(tokens: string[], origin: Position | undefined): Position | undefined {
  if (tokens.length < 3) return;
  const result = tokens.slice(0, 3).map((token, axis) => {
    return Math.floor(token.startsWith("~") ? (origin?.[axis] ?? NaN) + Number(token.slice(1)) : Number(token));
  });
  if (result.every(Number.isFinite)) return result as Position;
}

function affected(origin: Position | undefined, command: string): Bounds[] | undefined {
  // Generated template placement from #1047 can have its own positioned origin.
  const positioned = /^execute positioned (\S+ \S+ \S+) run (structure load .+)$/.exec(command);
  if (positioned) {
    const at = position(positioned[1]!.split(" "), origin);
    return at && affected(at, positioned[2]!);
  }
  const tokens: string[] = command.match(/"[^"]*"|\S+/g) ?? [];
  const [op, mode, id] = tokens;
  if (op === "structure" && mode === "load" && id) {
    const from = position(tokens.slice(3), origin);
    const structure = world.structureManager.get(id.replace(/^"|"$/g, ""));
    if (!from || !structure) return;
    const {x, y, z} = structure.size;
    const size = tokens[6] === "90_degrees" || tokens[6] === "270_degrees" ? [z, y, x] : [x, y, z];
    return [{from, to: from.map((n, i) => n + size[i]! - 1) as Position}];
  }
  const from = position(tokens.slice(1), origin);
  if (!from) return;
  if (op === "setblock") return [{from, to: from}];
  const to = position(tokens.slice(4), origin);
  if (!to) return;
  if (op === "fill") return [{from, to}];
  if (op === "clone") {
    const destination = position(tokens.slice(7), origin);
    if (!destination) return;
    const bounds = [{from: destination, to: destination.map((n, i) => n + Math.abs(from[i]! - to[i]!)) as Position}];
    if (tokens.includes("move", 10)) bounds.push({from, to});
    return bounds;
  }
}

/** Whether a command that the runtime delegates can replace blocks. */
export function writesBlocks(command: string): boolean {
  const terminal = command.startsWith("execute ") ? command.split(" run ", 2)[1] : command;
  return !!terminal && /^(?:setblock |fill |clone |structure load )/.test(terminal);
}

/** Whether a `setblock` or `fill` breaks the blocks first, with their drops, as Java's destroy mode does. */
export const breaksBlocks = (command: string): boolean => /^(?:setblock|fill) /.test(command) && command.split(" ").includes("destroy", 4);

/** Whether the command places a structure template, whose blocks bring their own block entities. */
export const placesTemplate = (command: string): boolean => /(?:^| run )structure load /.test(command);

/** The boxes a block write covers, or undefined when the extent is unknown. */
export function writtenBounds(origin: Position | undefined, command: string): Bounds[] | undefined {
  try { return affected(origin, command); } catch { /* An unavailable structure asset leaves the extent unknown. */ }
}

export const contains = ({from, to}: Bounds, at: readonly number[]): boolean =>
  at.every((n, i) => n >= Math.min(from[i]!, to[i]!) && n <= Math.max(from[i]!, to[i]!));
