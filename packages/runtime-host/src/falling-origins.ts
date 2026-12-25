import { containerLockKey, dimensionId, type FallingJavaBlock, type Position } from "@je2be/core/host";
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

export function followFallingBlocks(value: boolean): void { following = value; origins.clear(); }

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
  for (const {from, to} of writtenBounds(origin, command) ?? []) {
    const box = blockBox([from, to]);
    if (box.from.every((n, axis) => n === box.to[axis])) { followFallable(dimension, {x: box.from[0], y: box.from[1], z: box.from[2]}); continue; }
    followBox(dimension, box);
  }
}

function followBox(dimension: string, box: Bounds): void {
  const {from: [x1, y1, z1], to: [x2, top, z2]} = box;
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
