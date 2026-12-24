import { system, world, type Dimension, type Entity } from "@minecraft/server";
import { nbt, paintingBlock, paintingCenter, paintingSize, paintingStructureId, type NbtTag, type PaintingFacing, type Position, type RuntimeState } from "@je2be/core/host";
import { boardScores, moveScores, type BoardScore } from "./move-scores.ts";
import { attempt } from "./host-result.ts";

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
 * Place a painting with its base block, or return undefined when Bedrock placed none. Bedrock drops it as an item in the next
 * tick when no wall holds it or something is in the way (poc/painting); this cannot tell.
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

interface Copied {state: PaintingState; tags: string[]; name: string; properties: [string, ReturnType<Entity["getDynamicProperty"]>][]; board: BoardScore[]}
function copied(entity: Entity, state: PaintingState): Copied {
  return {
    state, tags: entity.getTags(), name: entity.nameTag, board: boardScores(entity),
    properties: entity.getDynamicPropertyIds().flatMap(id => id === property ? [] : [[id, entity.getDynamicProperty(id)]]),
  };
}
/**
 * The painting that took the place of the one with an ID. Contexts keep the ID of their executor, so `@s` in the lines after
 * a write of `variant` still names the old painting (#1350). Commands end in the tick that started them.
 */
const replacements = new Map<string, {id: string; tick: number}>();
export function currentId(id: string): string {
  for (let next = replacements.get(id); next; next = replacements.get(id)) id = next.id;
  return id;
}
/** `world.getEntity` for an ID that a running command may have kept from before a painting was replaced. */
export const currentEntity = (id: string): Entity | undefined => world.getEntity(currentId(id));

/** Place a painting that takes everything from the one with the ID `old`. */
function placeCopy(dimension: Dimension, old: string, {state, tags, name, properties, board}: Copied, scores: RuntimeState["scores"]): Entity {
  const placed = placePainting(dimension, state, tags);
  if (!placed) throw Error(`variant: Bedrock did not place the painting ${state.variant} at ${state.block.join(" ")}`);
  try {
    for (const [id, value] of properties) placed.setDynamicProperty(id, value);
    if (name) placed.nameTag = name;
    moveScores(old, board, placed, scores);
  } catch (error) { placed.remove(); throw error; }
  replacements.set(old, {id: placed.id, tick: system.currentTick});
  return placed;
}

/** What to put back when Bedrock drops a painting whose variant was just written. */
interface Rewritten {
  dimension: Dimension; tick: number; scores: RuntimeState["scores"];
  /** The last variant that Bedrock accepted. */
  variant: string;
  latest: Copied;
  /** Painting items that lay there before. */
  items: ReadonlySet<string>;
}
const rewritten = new Map<string, Rewritten>();
/** Bedrock checks the wall and the space of a new painting in its first tick (poc/painting). */
const checkTicks = 2;

const droppedNear = (dimension: Dimension, {variant, facing, block}: PaintingState): Entity[] => {
  const [x, y, z] = paintingCenter(block, facing, paintingSize(variant)!);
  return dimension.getEntities({type: "minecraft:item", location: {x, y, z}, maxDistance: 4, closest: 16})
    .filter(item => item.getComponent("minecraft:item")?.itemStack.typeId === "minecraft:painting");
};

/**
 * Java keeps the base block and the facing. Bedrock needs a new painting, which takes the tags, properties and scores of the
 * old one. The old one goes last, so that it stays when this throws. Bedrock drops a variant that does not fit only after
 * the command ended; `restorePaintings` then puts the old variant back.
 */
export function writePaintingVariant(entity: Entity, variant: string, scores: RuntimeState["scores"]): void {
  if (!isPainting(entity)) throw Error("variant is writable for paintings only");
  const state = paintingState(entity);
  if (!state) throw Error(unknown);
  if (!paintingSize(variant)) throw Error(`variant: Bedrock has no painting ${variant}`);
  const {dimension, id} = entity, latest = copied(entity, {...state, variant});
  const items = new Set(droppedNear(dimension, latest.state).map(item => item.id));
  const placed = placeCopy(dimension, id, latest, scores);
  const accepted = rewritten.get(id)?.variant ?? state.variant;
  rewritten.delete(id);
  rewritten.set(placed.id, {dimension, tick: system.currentTick, scores, variant: accepted, latest, items});
  entity.remove();
}

function restoreDropped(id: string, {dimension, scores, variant, latest, items}: Rewritten): void {
  // A painting that a command removed leaves no item.
  const item = droppedNear(dimension, latest.state).find(dropped => !items.has(dropped.id));
  if (!item) return;
  const {state} = latest;
  placeCopy(dimension, id, {...latest, state: {...state, variant}}, scores);
  item.remove();
  console.warn(`[je2be] variant: Bedrock dropped the painting ${state.variant} at ${state.block.join(" ")}, so it is ${variant} again`);
}

/** Later commands of the same tick can change a painting before Bedrock drops it. */
export function trackPaintings(): void {
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    const entry = rewritten.get(removedEntity.id), state = entry && paintingState(removedEntity);
    if (state) entry.latest = copied(removedEntity, state);
  });
}

/**
 * Put back the paintings that Bedrock dropped because the variant written to them does not fit (#1200). Runs before the
 * commands of a tick, so that they never miss a painting; the event after a removal comes too late for that.
 */
export function restorePaintings(): void {
  for (const [id, {tick}] of replacements) if (system.currentTick - tick > checkTicks) replacements.delete(id);
  for (const [id, entry] of rewritten) {
    const result = attempt(() => {
      if (world.getEntity(id)?.isValid) {
        if (system.currentTick - entry.tick > checkTicks) rewritten.delete(id);
        return;
      }
      rewritten.delete(id);
      restoreDropped(id, entry);
    });
    // Nothing here may stop the runtime.
    if (result.ok) continue;
    rewritten.delete(id);
    console.warn(`[je2be] variant: could not put a dropped painting back: ${result.error.message}`);
  }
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
