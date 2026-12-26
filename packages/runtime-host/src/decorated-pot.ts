import { BlockVolume, system, world, type Block, type Dimension, type Entity, type ItemStack, type Vector3 } from "@minecraft/server";
import { BEDROCK_BLOCK_LIMIT, dimensionId, type Position } from "@je2be/core/host";
import { breaksBlocks, clonedBounds, contains, placesTemplate, writesBlocks, writtenBounds, type Bounds } from "./block-writes.ts";
import { blockBox, volume } from "./fill-split.ts";
import { attempt } from "./host-result.ts";
import { probeHooks } from "./probe-hooks.ts";

// The item inside a decorated pot (#1033). No script API exposes it, so a copy of the pot is broken and its drops are read,
// all in one tick (measured in poc/block-nbt-keys, #1006). The pot itself stays as it is.

export const potType = "minecraft:decorated_pot";
/** The pot could not be read. It is not the same as an empty pot: conditions on it fail. */
export class UnreadablePot extends Error {}

type Read = {at: Vector3; dimension: string; stack: ItemStack | undefined};
/** What this tick's reads found, so that a pot is copied once however many lines read it. */
const reads = new Map<string, Read>();
let readTick = -1;
/** Where the last copy of each chunk was made. */
const spots = new Map<string, Vector3>();
const reported = new Set<string>();

/** Columns of a chunk whose neighbors are in the same chunk, and so loaded with the pot. */
const columns = [[8, 8], [3, 3], [12, 3], [3, 12], [12, 12]] as const;
const sides = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]] as const;

/** Whether a loaded block is air that touches only air, so that a copy placed there wakes no observer, fluid or redstone. */
export function isolatedAir(dimension: Dimension, {x, y, z}: Vector3): boolean {
  const air = (x: number, y: number, z: number) => dimension.getBlock({x, y, z})?.isAir === true;
  return air(x, y + 1, z) && air(x, y - 1, z) && sides.every(([dx, dz]) => air(x + dx, y, z + dz));
}

/** A place for the copy of the pot. */
function emptySpot(pot: Block): Vector3 | undefined {
  const {dimension} = pot, {min, max} = dimension.heightRange;
  const air = (x: number, y: number, z: number) => dimension.getBlock({x, y, z})?.isAir === true;
  const free = (at: Vector3) => isolatedAir(dimension, at);
  const west = Math.floor(pot.x / 16) * 16, north = Math.floor(pot.z / 16) * 16;
  const key = `${dimension.id} ${west} ${north}`, last = spots.get(key);
  if (last && free(last)) return last;
  for (const [dx, dz] of columns) {
    const x = west + dx, z = north + dz;
    // From the top, where most worlds are empty. `run` counts the air blocks above and including y.
    for (let y = max - 1, run = 0; y > min; y--) {
      run = air(x, y, z) ? run + 1 : 0;
      const spot = {x, y: y + 1, z};
      if (run < 3 || !free(spot)) continue;
      spots.set(key, spot);
      return spot;
    }
  }
}

const dropsAt = (dimension: Dimension, {x, y, z}: Vector3): Entity[] =>
  dimension.getEntities({type: "minecraft:item", location: {x: x + 0.5, y: y + 0.5, z: z + 0.5}, maxDistance: 2});
const plain = (stack: ItemStack) => stack.nameTag === undefined && !stack.getRawLore().length;

function copyAndBreak(pot: Block): ItemStack | undefined {
  const {dimension} = pot, spot = emptySpot(pot);
  if (!spot) throw new UnreadablePot("no empty loaded place in the chunk to copy the pot to");
  const from = `${pot.x} ${pot.y} ${pot.z}`, to = `${spot.x} ${spot.y} ${spot.z}`;
  const before = new Set(dropsAt(dimension, spot).map(entity => entity.id));
  const stacks: ItemStack[] = [];
  try {
    if (!dimension.runCommand(`clone ${from} ${from} ${to}`).successCount) throw new UnreadablePot("Bedrock did not copy the pot");
    if (!dimension.runCommand(`setblock ${to} air destroy`).successCount) throw new UnreadablePot("Bedrock did not break the copy");
  } finally {
    if (dimension.getBlock(spot)?.typeId === potType) dimension.setBlockType(spot, "minecraft:air");
    for (const entity of dropsAt(dimension, spot)) {
      if (before.has(entity.id)) continue;
      const stack = entity.getComponent("minecraft:item")?.itemStack;
      if (stack) stacks.push(stack);
      entity.remove();
    }
  }
  // Without the game rule the pot drops only its contents.
  if (world.gameRules.doTileDrops) {
    const own = stacks.filter(stack => stack.typeId === potType && stack.amount === 1);
    if (!own.length) throw new UnreadablePot("the copy of the pot dropped nothing");
    stacks.splice(stacks.indexOf(own.find(plain) ?? own[0]!), 1);
  }
  if (stacks.length > 1) throw new UnreadablePot("the copy of the pot dropped more than one stack");
  return stacks[0];
}

/** The stack in a pot, or undefined for an empty one. Throws `UnreadablePot` when the pot cannot be read. */
export function potItem(pot: Block): ItemStack | undefined {
  if (readTick !== system.currentTick) forgetPots();
  readTick = system.currentTick;
  const dimension = pot.dimension.id.replace(/^minecraft:/, ""), at = pot.location, key = `${dimension} ${at.x} ${at.y} ${at.z}`;
  const known = reads.get(key);
  if (known) return known.stack;
  try {
    const stack = copyAndBreak(pot);
    reads.set(key, {at, dimension, stack});
    return stack;
  } catch (error) {
    const reason = error instanceof UnreadablePot ? error.message : String(error);
    if (!reported.has(key)) {
      reported.add(key);
      console.warn(`[je2be] decorated pot at ${key}: cannot read the item: ${reason}`);
    }
    throw new UnreadablePot(`cannot read the item of the decorated pot: ${reason}`);
  }
}

/** Forget the reads: something other than a runtime command may have changed the pots. */
export function forgetPots(): void { reads.clear(); }

/** Forget the pots that a delegated command may have replaced. */
export function forgetPotsForCommand(dimension: string, origin: Position | undefined, command: string): void {
  if (!reads.size || !writesBlocks(command)) return;
  const bounds = writtenBounds(origin, command), written = dimension.replace(/^minecraft:/, "");
  for (const [key, {at, dimension: where}] of reads) {
    if (where === written && (!bounds || bounds.some(box => contains(box, [at.x, at.y, at.z])))) reads.delete(key);
  }
}

/**
 * Bedrock blocks whose Java block has a block entity, so that a structure template keeps NBT for them. Java deletes the
 * item of a pot under these, but drops it when the template puts air or any other block there (#1167).
 */
const savedWithNbt = new RegExp(`^minecraft:(?:${[
  "(?:.+_)?chest", "(?:.+_)?shulker_box", "barrel", "hopper", "dispenser", "dropper", "crafter", "(?:lit_)?(?:furnace|blast_furnace|smoker)", "brewing_stand",
  "decorated_pot", "lectern", "jukebox", "chiseled_bookshelf", ".+_shelf", "(?:soul_)?campfire", "(?:.+_)?(?:standing|wall|hanging)_sign", "(?:standing|wall)_banner",
  ".+_(?:skull|head)", "(?:.+_)?command_block", "structure_block", "jigsaw", "(?:mob|trial)_spawner", "vault", "beacon", "conduit", "bell", "enchanting_table",
  "end_portal", "end_gateway", "(?:un)?powered_comparator", "daylight_detector(?:_inverted)?", "(?:calibrated_)?sculk_sensor", "sculk_(?:catalyst|shrieker)", "bee_nest", "beehive",
  "suspicious_(?:sand|gravel)", "potent_sulfur", "creaking_heart", "(?:.+_)?copper_golem_statue",
].join("|")})$`);

const inBlock = ({location: {x, y, z}}: Entity, at: Vector3) => Math.floor(x) === at.x && Math.floor(y) === at.y && Math.floor(z) === at.z;

/** The pots in the boxes. Blocks that are not loaded are left out: Bedrock does not write them now. */
function potsIn(dimension: Dimension, boxes: readonly Bounds[]): Vector3[] {
  return boxes.flatMap(({from: [x, y, z], to: [x2, y2, z2]}) => {
    if (x === x2 && y === y2 && z === z2) return dimension.getBlock({x, y, z})?.typeId === potType ? [{x, y, z}] : [];
    const found = dimension.getBlocks(new BlockVolume({x, y, z}, {x: x2, y: y2, z: z2}), {includeTypes: [potType]}, true);
    return [...found.getBlockLocationIterator()];
  });
}

/**
 * Chunk sections by whether they hold no pot, while lines that only write blocks follow each other (#1692). A query of a
 * whole section costs as much as one of a few blocks, and answers for the next lines too. Undefined outside such a run.
 */
let potFree: Map<string, boolean> | undefined;
export function potFreeRun(open: boolean): void { potFree = open ? new Map() : undefined; }

/** The box in whole sections. */
const sectionsOf = ({from, to}: Bounds): Bounds => {
  const box = blockBox([from, to]);
  return {from: box.from.map(n => n >> 4) as Position, to: box.to.map(n => n >> 4) as Position};
};
function sectionKeys(dimension: string, {from, to}: Bounds): string[] {
  const keys: string[] = [], id = dimensionId(dimension);
  for (let x = from[0]; x <= to[0]; x++) for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) keys.push(`${id} ${x} ${y} ${z}`);
  return keys;
}

/** Whether the run already knows, or now finds, that no pot is near the boxes. False says nothing. */
function noPotsNear(dimension: string, boxes: readonly Bounds[]): boolean {
  const known = potFree;
  return !!known && boxes.every(box => {
    const sections = sectionsOf(box);
    if (volume(sections) * 4096 > BEDROCK_BLOCK_LIMIT) return false;
    const keys = sectionKeys(dimension, sections);
    if (keys.some(key => !known.has(key))) {
      const whole = {from: sections.from.map(n => n * 16) as Position, to: sections.to.map(n => n * 16 + 15) as Position};
      const pots = attempt(() => potsIn(world.getDimension(dimension), [whole]));
      if (!pots.ok) return false;
      for (const key of keys) known.set(key, true);
      for (const {x, y, z} of pots.value) known.set(sectionKeys(dimension, sectionsOf({from: [x, y, z], to: [x, y, z]}))[0]!, false);
    }
    else if (keys.every(key => known.get(key))) {
      probeHooks.reuse?.hit("no pots", `${dimension} ${[...box.from, ...box.to].join(" ")}`, true, () => !potsIn(world.getDimension(dimension), [box]).length);
    }
    return keys.every(key => known.get(key));
  });
}

/** A write may have put a pot into the boxes, or anywhere. */
export function potsMayBeIn(dimension: string, boxes: readonly Bounds[] | undefined): void {
  if (!potFree?.size) return;
  if (!boxes) { potFree.clear(); return; }
  for (const box of boxes) for (const key of sectionKeys(dimension, sectionsOf(box))) potFree.delete(key);
}
/** The same for a delegated command, asked before it runs: a `clone` can move the pots of its source. */
export function mayPlacePot(dimension: string, origin: Position | undefined, command: string): boolean {
  if (!potFree) return false;
  if (command.includes("decorated_pot") || placesTemplate(command)) return true;
  if (!/(?:^| run )clone /.test(command)) return false;
  const source = clonedBounds(origin, command);
  return !source || !noPotsNear(dimension, [source]);
}

/**
 * Java deletes the item of a pot that another block replaces; Bedrock drops it (#1167). It appears in the block of the pot
 * during the write, while what neighbors drop comes in a later tick (poc/pot-replace). Call the result right after the write.
 * `template`: a structure template wrote the blocks.
 */
export function watchPots(dimension: string, boxes: readonly Bounds[], template = false): (() => void) | undefined {
  if (noPotsNear(dimension, boxes)) return;
  const found = attempt(() => {
    const target = world.getDimension(dimension);
    return potsIn(target, boxes).map(at => ({target, at, before: new Set(dropsAt(target, at).map(entity => entity.id))}));
  });
  if (!found.ok || !found.value.length) return;
  return () => {
    for (const {target, at, before} of found.value) {
      if (template && !savedWithNbt.test(target.getBlock(at)?.typeId ?? "")) continue;
      for (const entity of dropsAt(target, at)) if (!before.has(entity.id) && inBlock(entity, at)) entity.remove();
    }
  };
}

/** {@link watchPots} for a delegated command. Java's destroy mode drops the item too. */
export function watchPotsForCommand(dimension: string, origin: Position | undefined, command: string): (() => void) | undefined {
  if (!writesBlocks(command) || breaksBlocks(command)) return;
  const boxes = writtenBounds(origin, command);
  return boxes && watchPots(dimension, boxes, placesTemplate(command));
}

/** {@link watchPots} for a write of one block through the script API or a command of the host. */
export function replacingPot<T>(dimension: string, at: Position, mode: string, write: () => T): T {
  const settle = mode === "destroy" ? undefined : watchPots(dimension, [{from: at, to: at}]);
  try { return write(); } finally { settle?.(); }
}
