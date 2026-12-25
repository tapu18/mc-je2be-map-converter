import {
  alsoMatched, BEDROCK_BLOCK_LIMIT, containerLockKey, dimensionId, facings, loadedFacing, lostFacingFilter, rememberedFacing, resolvePosition,
  type Block as JavaBlock, type BlockValue, type CommandIR, type CommandResult, type ExecutionContext, type ExecutionHost, type HorizontalFacing, type Position, type RememberedBlocks,
} from "@je2be/core/host";
import { BlockVolume, world, type Block, type BlockPermutation, type Vector3 } from "@minecraft/server";
import { position, type Bounds } from "./block-writes.ts";
import { NATIVE_FAILED } from "./diagnostics.ts";
import { clonedFilter, filledStates, type State } from "./fill-count.ts";
import { blockBox, splitBox, volume, writable } from "./fill-split.ts";
import { nativeCommand } from "./host-api.ts";
import { attempt } from "./host-result.ts";

// The `facing` of buttons and levers on floors and ceilings (#1341). Bedrock does not have it, so the pack keeps it per
// position, for the blocks that conditions of the world name. Every command that can place such a block runs through the
// runtime. What a player or anything else places is forgotten, and a condition on it then fails as ambiguous.

const prefix = "je2be:facing:";
type Save = (key: string, value: string | undefined) => void;
type Structure = NonNullable<RememberedBlocks["structures"]>[number];

export class RememberedBlockRegistry {
  /** Bedrock block type by Java ID. */
  readonly types: ReadonlyMap<string, string>;
  readonly bedrockTypes: ReadonlySet<string>;
  readonly structures: ReadonlyMap<string, Structure>;
  private readonly initial: ReadonlySet<string>;
  private readonly known = new Map<string, HorizontalFacing>();
  private readonly save: Save;

  constructor({types, saved, structures = []}: RememberedBlocks, stored: Iterable<[string, string]>, save: Save) {
    this.types = new Map(types);
    this.bedrockTypes = new Set(this.types.values());
    this.structures = new Map(structures.map(structure => [structure[0], structure]));
    this.save = save;
    for (const [dimension, blocks] of saved) for (let i = 0; i < blocks.length; i += 4) {
      this.known.set(containerLockKey(dimension, [blocks[i]!, blocks[i + 1]!, blocks[i + 2]!]), facings[blocks[i + 3]!]!);
    }
    this.initial = new Set(this.known.keys());
    for (const [key, value] of stored) {
      const facing = facings.find(name => name === value);
      if (facing) this.known.set(key, facing); else this.known.delete(key);
    }
  }
  get(dimension: string, at: Position): HorizontalFacing | undefined { return this.known.get(containerLockKey(dimensionId(dimension), at)); }
  set(dimension: string, at: Position, facing: HorizontalFacing | undefined): void {
    const key = containerLockKey(dimensionId(dimension), at);
    if (this.known.get(key) === facing) return;
    if (facing) this.known.set(key, facing); else this.known.delete(key);
    this.save(prefix + key, facing ?? (this.initial.has(key) ? "none" : undefined));
  }
}

let registry: RememberedBlockRegistry | undefined;
export function setRememberedBlocks(value: RememberedBlockRegistry | undefined): void { registry = value; }
export function* storedFacings(): Generator<[string, string]> {
  for (const id of world.getDynamicPropertyIds()) {
    const value = id.startsWith(prefix) ? world.getDynamicProperty(id) : undefined;
    if (typeof value === "string") yield [id.slice(prefix.length), value];
  }
}

/** Another block is at the position now, or one whose facing is not known. */
export function forgetFacing(dimension: string, {x, y, z}: Vector3): void { registry?.set(dimension, [x, y, z], undefined); }

/** The Java states that a Bedrock block can stand for, without those that contradict the remembered facing. */
export function withRememberedFacing(dimension: string, at: Position, type: string, candidates: readonly JavaBlock[]): readonly JavaBlock[] {
  if (candidates.length < 2 || !registry?.bedrockTypes.has(type)) return candidates;
  const facing = registry.get(dimension, at);
  const known = facing ? candidates.filter(({states}) => states.facing === facing) : [];
  return known.length ? known : candidates;
}

/** A `setblock`, `fill` or `clone` in Java's terms. */
export interface RememberedWrite {
  name: "setblock" | "fill" | "clone";
  /** The resolved block positions of the command: one, two corners, or two corners and the destination. */
  positions: Position[];
  modes: ReadonlySet<string>;
  placed?: BlockValue;
  filter?: BlockValue;
  /** The filter names a facing that only the pack knows, so the pack picks the blocks. */
  selects: boolean;
  /** The Bedrock filter of a `clone` that also matches other types, such as granite for stone (#1547). */
  shared?: State;
  read(at: Position): readonly JavaBlock[] | undefined;
}

export function rememberedWrite(command: NonNullable<CommandIR["command"]>, native: string, context: ExecutionContext, source: string, host: ExecutionHost): {remembered?: RememberedWrite} {
  const {name, nodes} = command;
  if (name !== "setblock" && name !== "fill" && name !== "clone") return {};
  const selects = lostFacingFilter(command) !== undefined;
  const value = (argument: string) => {
    const found = nodes.find(node => node.kind === "argument" && node.name === argument)?.value;
    return found?.kind === "block" ? found : undefined;
  };
  const placed = value("block"), filter = value("filter");
  const cloneFilter = name === "clone" ? clonedFilter(native) : undefined;
  const shared = cloneFilter && alsoMatched(cloneFilter.id).length ? cloneFilter : undefined;
  if (!selects && !shared && (!registry || name !== "clone" && !registry.types.has(placed?.id ?? ""))) return {};
  const positions = nodes.filter(node => node.value?.kind === "coordinates")
    .map(node => resolvePosition(node, source, context, host).map(Math.floor) as Position);
  return {remembered: {
    name, positions, selects, ...(placed && {placed}), ...(filter && {filter}), ...(shared && {shared}),
    modes: new Set(nodes.filter(node => node.kind === "literal").map(node => node.name)),
    read: at => {
      const candidates = host.readBlockCandidates?.(context.dimension, at);
      return candidates && !("error" in candidates) ? candidates : undefined;
    },
  }};
}

/** Whether the block is one that the filter names, or undefined when that depends on what is not known. */
function matches(write: RememberedWrite, at: Position): boolean | undefined {
  const {filter} = write, candidates = write.read(at);
  if (!filter || !candidates?.length) return;
  const matching = candidates.filter(({id, states}) => id === filter.id && Object.entries(filter.states).every(([key, value]) => states[key] === value));
  return matching.length === candidates.length ? true : matching.length ? undefined : false;
}

const toPosition = ({x, y, z}: Vector3): Position => [x, y, z];
const blockAt = (dimension: string, [x, y, z]: Position): Block | undefined => {
  const read = attempt(() => world.getDimension(dimension).getBlock({x, y, z}));
  return read.ok ? read.value : undefined;
};
const looksLike = (block: Block | undefined, permutation: BlockPermutation): boolean =>
  !!block && block.typeId === permutation.type.id && block.matches(permutation.type.id, permutation.getAllStates());

/** The positions in the box that hold one of the block types, which must not be air. Throws when a part is not loaded. */
export function find(dimension: string, box: Bounds, includeTypes: string[]): Position[] {
  const target = world.getDimension(dimension);
  return splitBox(box).flatMap(({from: [x, y, z], to: [x2, y2, z2]}) =>
    [...target.getBlocks(new BlockVolume({x, y, z}, {x: x2, y: y2, z: z2}), {includeTypes}).getBlockLocationIterator()].map(toPosition));
}

interface Source {at: Position; to: Position; permutation: BlockPermutation; waterlogged: boolean; facing: HorizontalFacing | undefined}
/** The source and destination of a `clone`, and the shift between them. */
function cloned({positions: [a, b, destination]}: RememberedWrite): {box: Bounds; to: Bounds; shift: Position} {
  const box = blockBox([a!, b!]), shift = destination!.map((n, axis) => n - box.from[axis]!) as Position;
  return {box, to: {from: destination!, to: box.to.map((n, axis) => n + shift[axis]!) as Position}, shift};
}
const overlaps = (a: Bounds, b: Bounds): boolean => a.from.every((n, axis) => n <= b.to[axis]! && b.from[axis]! <= a.to[axis]!);
const overlapError = {success: false, error: "the source and destination areas of the clone overlap"} as const;

function cloneSource(dimension: string, at: Position, shift: Position): Source {
  const {permutation, isWaterlogged: waterlogged} = blockAt(dimension, at)!;
  return {at, to: at.map((n, axis) => n + shift[axis]!) as Position, permutation, waterlogged, facing: registry?.get(dimension, at)};
}

/** Whether the source of a `clone` has blocks that Bedrock would copy against the filter. If not, it can run the command as a whole. */
export function mixesSharedIds(dimension: string, write: RememberedWrite): boolean {
  if (!write.shared) return false;
  const {box} = cloned(write), others = alsoMatched(write.shared.id);
  if (volume(box) > BEDROCK_BLOCK_LIMIT) return false;
  const found = attempt(() => find(dimension, box, [...others]).length > 0);
  return found.ok && found.value;
}

/**
 * Run a `fill … replace` or `clone … filtered` whose filter tests a lost facing, or a `clone … filtered` whose filter
 * Bedrock also takes for other types, block by block. Nothing is written when the facing of one of the blocks is not known.
 */
export function writeSelected(dimension: string, write: RememberedWrite, command: string, limit = BEDROCK_BLOCK_LIMIT): CommandResult {
  const {filter, placed, positions, modes, shared} = write, kept = registry, type = shared?.id ?? kept?.types.get(filter!.id);
  if (!type || !kept && !shared) return {success: false, error: `ambiguous Java block state: the facing of ${filter!.id} is not remembered in this world`};
  const run = (line: string) => {
    const result = nativeCommand(dimension, line, "synchronous");
    return result.ok && result.value.status === "known" && result.value.successCount > 0;
  };
  const result = attempt((): CommandResult => {
    const {box, to, shift} = write.name === "clone" ? cloned(write) : {box: blockBox([positions[0]!, positions[1]!]), to: undefined, shift: undefined};
    if (volume(box) > limit) return {success: false, error: `too many blocks in the specified area (maximum ${limit}, specified ${volume(box)})`};
    if (![box, ...to ? [to] : []].every(area => writable(dimension, area))) return {success: false, error: "the fill area is not loaded or is outside the world"};
    if (to && !modes.has("force") && !modes.has("move") && overlaps(box, to)) return overlapError;
    const selected: Position[] = [];
    for (const at of find(dimension, box, [type])) {
      const block = shared && blockAt(dimension, at);
      const match = shared ? block?.typeId === shared.id && block.matches(shared.id, shared.states) : matches(write, at);
      if (match === undefined) return {success: false, error: `ambiguous Java block state: the facing of the block at ${at.join(" ")} is not known`};
      if (match) selected.push(at);
    }
    let count = 0;
    if (shift) {
      // Copy the far side first, so that no source is overwritten before it is read.
      const forward = (shift.find(n => n !== 0) ?? 0) > 0 ? -1 : 1;
      const order = (a: Position, b: Position) => forward * (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
      for (const {at, to, permutation, waterlogged, facing} of selected.sort(order).map(at => cloneSource(dimension, at, shift))) {
        const target = blockAt(dimension, to);
        if (!(looksLike(target, permutation) && target!.isWaterlogged === waterlogged) && !run(`clone ${at.join(" ")} ${at.join(" ")} ${to.join(" ")} replace normal`)) continue;
        count++;
        if (modes.has("move") && shift.some(n => n !== 0)) {
          run(`fill ${at.join(" ")} ${at.join(" ")} air`);
          kept?.set(dimension, at, undefined);
        }
        kept?.set(dimension, to, facing);
      }
    } else {
      const block = /^fill (?:\S+ ){6}(.+?) replace /.exec(command)?.[1], state = filledStates(command)?.placed;
      if (!block || !state) throw Error(`unsupported fill: ${command}`);
      const facing = placed && kept?.types.has(placed.id) ? rememberedFacing(placed.id, placed.states) : undefined;
      for (const at of selected) {
        const same = blockAt(dimension, at)?.matches(state.id, state.states) ?? false;
        if (same ? kept?.get(dimension, at) === facing : !run(`fill ${at.join(" ")} ${at.join(" ")} ${block}`)) continue;
        count++;
        kept?.set(dimension, at, facing);
      }
    }
    return count ? {success: true, result: count} : {success: false, error: NATIVE_FAILED};
  });
  return result.ok ? result.value : {success: false, error: result.error.message};
}

function* positionsIn({from, to}: Bounds): Generator<Position> {
  for (let x = from[0]; x <= to[0]; x++) for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) yield [x, y, z];
}

const AIR = "minecraft:air";
/**
 * The positions that a `setblock` or `fill` writes, seen before it. `getBlocks` leaves out the air of a section that
 * never held a block, and takes every block for air in one that has held a waterlogged block (#1477). So it is only
 * asked for other blocks, and air is told by the type at each position (#1501).
 */
function targets(dimension: string, {name, positions, modes}: RememberedWrite, command: string): Position[] {
  const [from, to = from] = positions, box = blockBox([from!, to!]);
  if (!writable(dimension, box)) return [];
  const filters = modes.has("keep") ? [{id: AIR, states: {}}] : name === "fill" ? filledStates(command)?.filters : undefined;
  if (filters) {
    const ids = [...new Set(filters.map(({id}) => id))];
    return (ids.includes(AIR) ? [...positionsIn(box)] : find(dimension, box, ids)).filter(at => {
      const block = blockAt(dimension, at);
      return filters.some(({id, states}) => block?.typeId === id && block.matches(id, states));
    });
  }
  const all = [...positionsIn(box)];
  return modes.has("hollow") || modes.has("outline") ? all.filter(at => at.some((n, axis) => n === box.from[axis] || n === box.to[axis])) : all;
}

/**
 * Follow the facings through a delegated write that Bedrock runs as a whole. Call the result after the command. It returns
 * how many blocks Java changes (`setblock`, `fill`) or copies (`clone`), or 0 when that is Bedrock's to say.
 */
export function watchRemembered(dimension: string, write: RememberedWrite, command: string): ((applied: boolean) => number) | undefined {
  const kept = registry;
  if (!kept) return;
  const prepared = attempt((): ((applied: boolean) => number) | undefined => {
    if (write.name === "clone") {
      const {box, to, shift} = cloned(write), {filter, modes} = write;
      if (!modes.has("force") && !modes.has("move") && overlaps(box, to)) return;
      const sources = find(dimension, box, [...kept.bedrockTypes]).filter(at => !filter || matches(write, at)).map(at => cloneSource(dimension, at, shift));
      if (!sources.length) return;
      return applied => {
        const arrived = sources.filter(({to, permutation}) => looksLike(blockAt(dimension, to), permutation));
        if (!applied && arrived.length < sources.length) return 0;
        if (modes.has("move")) for (const {at} of sources) kept.set(dimension, at, undefined);
        for (const {to, facing} of arrived) kept.set(dimension, to, facing);
        return applied ? 0 : arrived.length;
      };
    }
    const state = filledStates(write.name === "fill" ? command : command.replace(/^setblock (\S+ \S+ \S+) /, "fill $1 $1 "))?.placed;
    if (!state) return;
    const facing = rememberedFacing(write.placed!.id, write.placed!.states);
    const cells = targets(dimension, write, command).map(at => ({at, before: blockAt(dimension, at)?.matches(state.id, state.states) ? kept.get(dimension, at) : null}));
    return applied => {
      let turned = 0, changed = 0;
      for (const {at, before} of cells) {
        if (!blockAt(dimension, at)?.matches(state.id, state.states)) continue;
        if (before === null) changed++; else if (before !== facing) turned++;
        kept.set(dimension, at, facing);
      }
      return turned && (applied || !changed) ? turned + changed : 0;
    };
  });
  return prepared.ok ? prepared.value : undefined;
}

/** Take over the facings of a structure that was just placed. */
export function rememberStructure(dimension: string, origin: Position | undefined, command: string): void {
  if (!registry?.structures.size) return;
  const [, positioned, load] = /^(?:execute positioned (\S+ \S+ \S+) run )?structure load (.+)$/.exec(command) ?? [];
  const tokens = load?.match(/"[^"]*"|\S+/g);
  const structure = tokens && registry.structures.get(tokens[0]!.replace(/^"|"$/g, ""));
  if (!structure) return;
  const corner = position(tokens.slice(1), positioned ? position(positioned.split(" "), origin) : origin);
  if (!corner) return;
  const [, size, blocks] = structure;
  for (let i = 0; i < blocks.length; i += 4) {
    const placed = loadedFacing(size, [blocks[i]!, blocks[i + 1]!, blocks[i + 2]!], facings[blocks[i + 3]!]!, tokens[4] ?? "", tokens[5] ?? "");
    registry.set(dimension, corner.map((n, axis) => n + placed.at[axis]!) as Position, placed.facing);
  }
}
