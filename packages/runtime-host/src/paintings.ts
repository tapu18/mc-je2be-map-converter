import { world, type Dimension, type Entity } from "@minecraft/server";
import { nbt, paintingBlock, paintingCenter, paintingSize, paintingStructureId, type NbtTag, type PaintingFacing, type Position } from "@je2be/core/host";

// Paintings that the runtime placed (#1181). Bedrock keeps a painting's motif and wall in data that scripts cannot read, and
// has no way to place a painting of a given motif but a structure. Java's base block, facing and variant stay in a property.

const property = "je2be:painting";
export const isPainting = (entity: Entity): boolean => entity.typeId === "minecraft:painting";

export interface PaintingState { variant: string; facing: PaintingFacing; block: Position }

export function paintingState(entity: Entity): PaintingState | undefined {
  const value = isPainting(entity) ? entity.getDynamicProperty(property) : undefined;
  return typeof value === "string" ? JSON.parse(value) as PaintingState : undefined;
}

const unknown = "painting variant and facing are known only for paintings that LOAD structure blocks or summon placed";

/**
 * Place a painting with its base block. Bedrock drops it as an item when no wall holds it or another painting is in the way
 * (poc/painting), and then this returns undefined.
 */
export function placePainting(dimension: Dimension, state: PaintingState, tags: readonly string[]): Entity | undefined {
  const center = paintingCenter(state.block, state.facing, paintingSize(state.variant)!), [x, y, z] = paintingBlock(center);
  const near = {type: "minecraft:painting", location: {x: center[0], y: center[1], z: center[2]}, maxDistance: 3};
  const before = new Set(dimension.getEntities(near).map(entity => entity.id));
  world.structureManager.place(paintingStructureId(state.variant, state.facing), dimension, {x, y, z}, {includeBlocks: false});
  const placed = dimension.getEntities(near).find(entity => !before.has(entity.id));
  if (!placed) return;
  placed.setDynamicProperty(property, JSON.stringify(state));
  for (const tag of tags) placed.addTag(tag);
  return placed;
}

export function readPaintingField(entity: Entity, key: "variant" | "facing"): {value: NbtTag} | {error: string} {
  if (!isPainting(entity)) return {error: `${key} is available for paintings only`};
  const state = paintingState(entity);
  if (!state) return {error: unknown};
  return {value: key === "variant" ? nbt.string(state.variant) : nbt.byte(state.facing)};
}

/** Java keeps the base block and the facing. Bedrock needs a new painting, which takes the tags and properties of the old one. */
export function writePaintingVariant(entity: Entity, variant: string): void {
  if (!isPainting(entity)) throw Error("variant is writable for paintings only");
  const state = paintingState(entity);
  if (!state) throw Error(unknown);
  if (!paintingSize(variant)) throw Error(`variant: Bedrock has no painting ${variant}`);
  const {dimension} = entity, tags = entity.getTags(), name = entity.nameTag;
  const properties = entity.getDynamicPropertyIds().flatMap(id => id === property ? [] : [[id, entity.getDynamicProperty(id)] as const]);
  // Bedrock drops a painting placed over another one.
  entity.remove();
  const placed = placePainting(dimension, {...state, variant}, tags);
  if (!placed) throw Error(`variant: Bedrock dropped the painting ${variant} at ${state.block.join(" ")}`);
  for (const [id, value] of properties) placed.setDynamicProperty(id, value);
  if (name) placed.nameTag = name;
}

/** Java moves a painting to the block that contains the destination and puts its center there again. */
export function settlePainting(entity: Entity): void {
  const state = isPainting(entity) ? paintingState(entity) : undefined;
  if (!state) return;
  const {x, y, z} = entity.location, block = paintingBlock([x, y, z]);
  const [cx, cy, cz] = paintingCenter(block, state.facing, paintingSize(state.variant)!);
  if (cx !== x || cy !== y || cz !== z) entity.teleport({x: cx, y: cy, z: cz});
  entity.setDynamicProperty(property, JSON.stringify({...state, block}));
}
