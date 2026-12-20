import { system, world, type Block, type Dimension, type Entity, type ItemStack, type Vector3 } from "@minecraft/server";
import type { Position } from "@je2be/core/host";
import { contains, writesBlocks, writtenBounds } from "./block-writes.ts";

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

/** An air block that touches only air, so that the copy wakes no observer, fluid or redstone. */
function emptySpot(pot: Block): Vector3 | undefined {
  const {dimension} = pot, {min, max} = dimension.heightRange;
  const air = (x: number, y: number, z: number) => dimension.getBlock({x, y, z})?.isAir === true;
  const free = ({x, y, z}: Vector3) => air(x, y + 1, z) && air(x, y - 1, z) && sides.every(([dx, dz]) => air(x + dx, y, z + dz));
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
  const bounds = writtenBounds(origin, command);
  for (const [key, {at, dimension: where}] of reads) {
    if (where === dimension && (!bounds || bounds.some(box => contains(box, [at.x, at.y, at.z])))) reads.delete(key);
  }
}
