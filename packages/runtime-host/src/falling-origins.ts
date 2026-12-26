import { BEDROCK_BLOCK_LIMIT, containerLockKey, dimensionId, type FallingJavaBlock, type Position } from "@je2be/core/host";
import { system, world, type Entity, type Vector3 } from "@minecraft/server";
import { contains, writtenBounds, type Bounds } from "./block-writes.ts";
import { blockBox, volume } from "./fill-split.ts";
import { attempt } from "./host-result.ts";
import { find } from "./remembered-blocks.ts";

// Which block a falling block was (#1423). Bedrock tells scripts neither the block of the entity nor, once there is an
// entity, the block it was (poc/falling-block-kind). So the pack remembers the blocks that can fall where the runtime or a
// player writes a block, and those that stand on them. A block that falls for another reason, such as a piston, is not known.

const colors = ["white", "light_gray", "gray", "black", "brown", "red", "orange", "yellow", "lime", "green", "cyan", "light_blue", "blue", "purple", "magenta", "pink"];
/** Java blocks by Bedrock type. Those with states in Java are `partial`: only the ID is known. */
const fallable = new Map<string, FallingJavaBlock>([
  ...["sand", "red_sand", "gravel", "dragon_egg", ...colors.map(color => `${color}_concrete_powder`)].map(name => [`minecraft:${name}`, {id: `minecraft:${name}`}] as const),
  ...["anvil", "chipped_anvil", "damaged_anvil", "suspicious_sand", "suspicious_gravel", "pointed_dripstone", "scaffolding"].map(name => [`minecraft:${name}`, {id: `minecraft:${name}`, partial: true}] as const),
  // Bedrock's snow falls, and Java's breaks.
  ["minecraft:snow_layer", {id: "minecraft:snow", partial: true}],
]);
const fallableTypes = [...fallable.keys()];
const property = "je2be:fallen_from";
const limit = 20_000;

let following = false;
/** Bedrock type by `dimension x y z`. */
const origins = new Map<string, string>();
/** Bedrock type by entity ID, or null for a block that nobody followed. */
const fallen = new Map<string, string | null>();

/** The boxes that a run of block writes has written so far, by dimension and corners. Undefined outside a run. */
let written: Map<string, {dimension: string; box: Bounds}> | undefined;

export function followFallingBlocks(value: boolean): void { following = value; origins.clear(); written = undefined; }

/**
 * Lines that only write blocks follow each other from here on, or no longer do (#1692). Nothing falls or asks what fell
 * between them, so the last one is early enough to look at what all of them left.
 */
export function fallableWriteRun(open: boolean): void {
  const boxes = written;
  written = open ? new Map() : undefined;
  if (boxes?.size) followRun([...boxes.values()]);
}

function remember(dimension: string, [x, y, z]: Position, type: string | undefined): void {
  const key = containerLockKey(dimensionId(dimension), [x, y, z]);
  origins.delete(key);
  if (type === undefined || !fallable.has(type)) return;
  origins.set(key, type);
  if (origins.size > limit) origins.delete(origins.keys().next().value!);
}
const typeAt = (dimension: string, at: Vector3): string | undefined => {
  const read = attempt(() => world.getDimension(dimension).getBlock(at)?.typeId);
  return read.ok ? read.value : undefined;
};

/** Another block may be at the position now. What stands on it can fall next. */
export function followFallable(dimension: string, {x, y, z}: Vector3): void {
  if (!following) return;
  remember(dimension, [x, y, z], typeAt(dimension, {x, y, z}));
  for (let above = y + 1; ; above++) {
    const type = typeAt(dimension, {x, y: above, z});
    if (type === undefined || !fallable.has(type)) return;
    remember(dimension, [x, above, z], type);
  }
}

/** The same for a delegated command that wrote blocks. */
export function followFallableWrite(dimension: string, origin: Position | undefined, command: string): void {
  if (!following) return;
  for (const {from, to} of writtenBounds(origin, command) ?? []) followWritten(dimension, blockBox([from, to]));
}
/** The same for a write of one block. */
export function followFallableAt(dimension: string, at: Position): void {
  if (following) followWritten(dimension, {from: at, to: at});
}

function followWritten(dimension: string, box: Bounds): void {
  if (written) written.set(`${dimensionId(dimension)} ${box.from.join(" ")} ${box.to.join(" ")}`, {dimension, box});
  else followBox(dimension, box);
}

/**
 * One query of a box this large costs as much as one of a row of blocks (docs/findings/08-性能/1692-write-runs.md), so the
 * boxes in it share one, unless it finds more blocks that can fall than this. Sorting those out would cost more.
 */
const sharedVolume = BEDROCK_BLOCK_LIMIT, sharedFinds = 64;

function followRun(boxes: readonly {dimension: string; box: Bounds}[]): void {
  const regions: {dimension: string; hull: Bounds; boxes: Bounds[]}[] = [];
  for (const {dimension, box} of boxes) {
    const near = regions.find(region => region.dimension === dimension && volume(hullOf(region.hull, box)) <= sharedVolume);
    if (near) { near.hull = hullOf(near.hull, box); near.boxes.push(box); } else regions.push({dimension, hull: box, boxes: [box]});
  }
  for (const {dimension, hull, boxes} of regions) {
    // The query also fails where a part of the hull is not loaded or outside the world.
    if (boxes.length === 1 || !followHull(dimension, hull, boxes)) for (const box of boxes) followBox(dimension, box);
  }
}
const hullOf = (a: Bounds, b: Bounds): Bounds => ({
  from: a.from.map((n, axis) => Math.min(n, b.from[axis]!)) as Position, to: a.to.map((n, axis) => Math.max(n, b.to[axis]!)) as Position,
});

function followHull(dimension: string, {from, to: [x2, top, z2]}: Bounds, boxes: readonly Bounds[]): boolean {
  const found = attempt(() => find(dimension, {from, to: [x2, top + 1, z2]}, fallableTypes, sharedFinds));
  if (!found.ok) return false;
  // Only the written positions: a block that already fell elsewhere may not have been identified yet.
  if (origins.size) for (const box of boxes) forgetBox(dimensionId(dimension), box);
  for (const at of found.value) {
    const [x, y, z] = at;
    if (boxes.some(box => contains(box, at))) remember(dimension, at, typeAt(dimension, {x, y, z}));
    // What stands on a written block can fall next, with the column above it.
    else if (boxes.some(box => box.to[1] === y - 1 && contains(box, [x, y - 1, z]))) followFallable(dimension, {x, y, z});
  }
  return true;
}

function followBox(dimension: string, box: Bounds): void {
  const {from: [x1, y1, z1], to: [x2, top, z2]} = box;
  if (volume(box) === 1) return followFallable(dimension, {x: x1, y: y1, z: z1});
  if (origins.size) forgetBox(dimensionId(dimension), box);
  // The layer on top of the box has lost its support if the command removed it. One query reads both: each costs more
  // than a small write itself (#1511).
  const both = attempt(() => find(dimension, {from: [x1, y1, z1], to: [x2, top + 1, z2]}, fallableTypes));
  // Bedrock refuses a query that leaves the world, as above its top layer.
  const found = both.ok ? both : attempt(() => find(dimension, box, fallableTypes));
  for (const at of found.ok ? found.value : []) {
    const [x, y, z] = at;
    if (y > top) followFallable(dimension, {x, y, z}); else remember(dimension, at, typeAt(dimension, {x, y, z}));
  }
}

/** Forget the box by its positions or by the known ones, whichever are fewer. */
function forgetBox(dimension: string, box: Bounds): void {
  if (volume(box) > origins.size) {
    const scope = dimension + " ";
    for (const key of [...origins.keys()]) {
      if (key.startsWith(scope) && contains(box, key.slice(scope.length).split(" ").map(Number))) origins.delete(key);
    }
    return;
  }
  for (let x = box.from[0]; x <= box.to[0]; x++) for (let y = box.from[1]; y <= box.to[1]; y++) for (let z = box.from[2]; z <= box.to[2]; z++) {
    origins.delete(containerLockKey(dimension, [x, y, z]));
  }
}

/** The entity appears a fraction of a block below the one that it was. */
const cell = ({x, y, z}: Vector3): Vector3 => ({x: Math.floor(x), y: Math.floor(y + 0.5), z: Math.floor(z)});

function identify(entity: Entity): void {
  const at = cell(entity.location), dimension = entity.dimension.id, key = containerLockKey(dimensionId(dimension), [at.x, at.y, at.z]);
  const type = origins.get(key) ?? null;
  fallen.set(entity.id, type);
  if (type === null) return;
  entity.setDynamicProperty(property, type);
  // The block above falls in the next tick.
  followFallable(dimension, at);
}

/** Undefined for a block that nobody followed. */
export function readNaturalFall(entity: Entity): FallingJavaBlock | undefined {
  // Commands can see the entity before its spawn event.
  if (following && !fallen.has(entity.id) && !restore(entity)) identify(entity);
  return fallable.get(fallen.get(entity.id) ?? "");
}
function restore(entity: Entity): string | undefined {
  const saved = entity.getDynamicProperty(property);
  if (typeof saved !== "string") return;
  fallen.set(entity.id, saved);
  return saved;
}

/** `summoned`: the runtime itself created the entity and knows its block. */
export function trackNaturalFalls(summoned: (entity: Entity) => boolean): void {
  const falls = (entity: Entity) => following && entity.isValid && entity.typeId === "minecraft:falling_block" && !fallen.has(entity.id) && !summoned(entity);
  world.afterEvents.entitySpawn.subscribe(({entity}) => { if (falls(entity) && !restore(entity)) identify(entity); });
  // A loaded entity has moved since it fell, so its position tells nothing.
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (falls(entity) && !restore(entity)) fallen.set(entity.id, null); });
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    if (!fallen.delete(removedEntity.id)) return;
    // It may stand here now, and fall again later.
    const at = cell(removedEntity.location), dimension = removedEntity.dimension.id;
    system.run(() => followFallable(dimension, at));
  });
}
