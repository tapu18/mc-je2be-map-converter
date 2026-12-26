import { world } from "@minecraft/server";
import { dimensionId, type Position } from "@je2be/core/host";
import { attempt } from "./host-result.ts";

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

/** The box that a plain `clone` reads, or undefined when it is not known. */
export function clonedBounds(origin: Position | undefined, command: string): Bounds | undefined {
  if (!command.startsWith("clone ")) return;
  const tokens = command.split(" "), from = position(tokens.slice(1), origin), to = position(tokens.slice(4), origin);
  return from && to && {from, to};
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

/** The last command with absolute coordinates only. Everything that follows a write asks for the same one (#1511). */
let last: {command: string; bounds: Bounds[] | undefined} | undefined;

/** The boxes a block write covers, or undefined when the extent is unknown. */
export function writtenBounds(origin: Position | undefined, command: string): Bounds[] | undefined {
  if (last?.command === command) return last.bounds;
  let bounds: Bounds[] | undefined;
  try { bounds = affected(origin, command); } catch { /* An unavailable structure asset leaves the extent unknown. */ }
  if (/^(?:setblock|fill|clone) [^~^]*$/.test(command)) last = {command, bounds};
  return bounds;
}

export const contains = ({from, to}: Bounds, at: readonly number[]): boolean =>
  at.every((n, i) => n >= Math.min(from[i]!, to[i]!) && n <= Math.max(from[i]!, to[i]!));

/** Values that the pack keeps for block entities, by `dimension x y z` (`containerLockKey`). */
export interface KeptValues<T extends object> {
  readonly size: number;
  keys(): Iterable<string>;
  get(key: string): T | undefined;
  /** The block at the key has no such value anymore. */
  drop(key: string): void;
  /** A `clone` wrote a copy of the block that has the value. */
  copy(key: string, value: T): void;
  /** The block type that the value belongs to, for values that name one. */
  blockType?(value: T): string;
  /** Block types that count as the same one, such as a lit and an unlit furnace. */
  family?(type: string): string;
}

/**
 * Follow kept values through a delegated block write (#1031, #1199). Call the result after a command that wrote something.
 * Java and Bedrock keep the block entity while the block type stays, except in `destroy` mode. `clone` copies the one of the
 * source, and a placed structure brings its own.
 */
export function followWrite<T extends object>(kept: KeptValues<T>, dimension: string, origin: Position | undefined, command: string): (() => void) | undefined {
  if (!kept.size || !writesBlocks(command)) return;
  const bounds = writtenBounds(origin, command), scope = dimensionId(dimension) + " ";
  const at = (key: string) => key.slice(scope.length).split(" ").map(Number) as Position;
  const typeAt = ([x, y, z]: Position) => {
    const read = attempt(() => world.getDimension(dimension).getBlock({x, y, z})?.typeId);
    return read.ok && read.value !== undefined ? kept.family?.(read.value) ?? read.value : undefined;
  };
  // A command of an unknown extent only loses the values whose block type changed.
  const replaces = bounds !== undefined && (placesTemplate(command) || breaksBlocks(command));
  const only = command.startsWith("setblock ") ? bounds?.[0]!.from : undefined;
  const here = only ? [scope + only.join(" ")].filter(key => kept.get(key)) : [...kept.keys()].filter(key => key.startsWith(scope));
  // Without an extent this reads every value's block, so the type in the value stands in for the block before.
  const typeBefore = (key: string) => bounds || !kept.blockType ? typeAt(at(key)) : undefined;
  const written = here.filter(key => !bounds || bounds.some(box => contains(box, at(key)))).map(key => ({key, value: kept.get(key), before: typeBefore(key)}));
  const copies: {key: string; source: string; value: T | undefined}[] = [];
  if (command.startsWith("clone ") && bounds) {
    const tokens = command.split(" "), a = position(tokens.slice(1), origin)!, b = position(tokens.slice(4), origin)!, to = bounds[0]!;
    const shift = (pos: Position, sign: number) => pos.map((n, i) => n + sign * (to.from[i]! - Math.min(a[i]!, b[i]!))) as Position;
    const targets = new Set(written.map(({key}) => key).filter(key => contains(to, at(key))));
    for (const key of here) if (contains({from: a, to: b}, at(key))) targets.add(scope + shift(at(key), 1).join(" "));
    for (const key of targets) {
      const from = shift(at(key), -1), source = typeAt(from), value = kept.get(scope + from.join(" "));
      if (source !== undefined) copies.push({key, source, value: value && (kept.blockType?.(value) ?? source) === source ? value : undefined});
    }
  }
  if (!written.length && !copies.length) return;
  return () => {
    for (const {key, value, before} of written) {
      // The write itself may have brought the new value.
      if (kept.get(key) !== value) continue;
      const after = typeAt(at(key));
      // Bedrock queues only structures for chunks that are not loaded.
      const gone = after === undefined ? replaces : replaces || before !== undefined && after !== before || after !== (kept.blockType?.(value!) ?? after);
      if (gone) kept.drop(key);
    }
    for (const {key, source, value} of copies) {
      // A masked or filtered clone leaves the block, and so its value, where the types differ.
      if (typeAt(at(key)) !== source) continue;
      if (value) kept.copy(key, value); else kept.drop(key);
    }
  };
}
