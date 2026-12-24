import { BlockPermutation, system, world, type Entity, type Vector3 } from "@minecraft/server";
import type { FallingJavaBlock, FallState } from "@je2be/core/host";
import { damageEntity } from "./damage.ts";
import { followFallable, readNaturalFall, trackNaturalFalls } from "./falling-origins.ts";

// Summoned falling blocks (#1212, poc/summon-falling). Bedrock moves them as Java does and breaks them at the same tick where
// they cannot stand, but it places the block 3 ticks late and has no damage of a script's choice. So the runtime ends the fall.

const property = "je2be:fall";
/** `top` is the highest point of the fall. `last` is where Bedrock removed the entity. */
interface Fall extends FallState { top: number; last?: {dimension: string; location: Vector3} }
const falls = new Map<string, Fall>();

export function startFall(entity: Entity, state: FallState): void {
  const fall: Fall = {...state, top: entity.location.y};
  entity.setDynamicProperty(property, JSON.stringify(fall));
  falls.set(entity.id, fall);
}
function restore(entity: Entity): void {
  const saved = entity.typeId === "minecraft:falling_block" && !falls.has(entity.id) ? entity.getDynamicProperty(property) : undefined;
  if (typeof saved === "string") falls.set(entity.id, JSON.parse(saved) as Fall);
}

/** Java hurts every living entity that touches the block where it lands. Bedrock has already lifted a mob there onto the block. */
function hurt({hurt, top}: Fall, dimension: string, at: Vector3): void {
  const amount = hurt ? Math.min(Math.floor(Math.ceil(top - at.y - 1) * hurt.amount), hurt.max) : 0;
  if (!hurt || amount <= 0) return;
  // The search is by distance from the feet, which can be far below a tall mob's top.
  for (const victim of world.getDimension(dimension).getEntities({location: at, maxDistance: 16, excludeTypes: ["minecraft:item", "minecraft:xp_orb", "minecraft:falling_block"]})) {
    if (!victim.isValid || !victim.getComponent("minecraft:health") && victim.typeId !== "minecraft:armor_stand") continue;
    const {center, extent} = victim.getAABB();
    if (Math.abs(center.x - at.x) < extent.x + 0.49 && Math.abs(center.z - at.z) < extent.z + 0.49 && center.y - extent.y < at.y + 1.01 && center.y + extent.y > at.y) {
      damageEntity(victim.id, {type: hurt.type, amount});
    }
  }
}

function land(entity: Entity, fall: Fall): void {
  const {dimension, location} = entity, block = dimension.getBlock(location);
  if (!block) return;
  falls.delete(entity.id);
  entity.remove();
  hurt(fall, dimension.id, location);
  // Bedrock has already dropped the item of a block that breaks.
  if (!fall.breaks) block.setPermutation(BlockPermutation.resolve(fall.block.id, fall.block.states));
  followFallable(dimension.id, block.location);
}

/** The Java block of a falling block, whether it was summoned or fell by itself (#1423). */
export function readFallingBlock(entity: Entity): FallingJavaBlock | undefined {
  restore(entity);
  const fall = falls.get(entity.id);
  return fall ? fall.java : readNaturalFall(entity);
}

/** Before the commands of a tick: what Java's falling blocks did at the end of the last one. */
function settle(id: string, fall: Fall): void {
  const entity = world.getEntity(id);
  if (entity?.isValid) {
    fall.top = Math.max(fall.top, entity.location.y);
    if (entity.isOnGround) land(entity, fall);
    return;
  }
  falls.delete(id);
  // Bedrock broke it, unless its chunk was unloaded.
  if (fall.last && world.getDimension(fall.last.dimension).isChunkLoaded(fall.last.location)) hurt(fall, fall.last.dimension, fall.last.location);
}

/** After the functions of a tick: a block that a command removed does not land. */
export function forgetRemovedFalls(): void {
  for (const id of falls.keys()) if (!world.getEntity(id)?.isValid) falls.delete(id);
}

export function trackFalls(): void {
  trackNaturalFalls(entity => { restore(entity); return falls.has(entity.id); });
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (entity.isValid) restore(entity); });
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    const fall = falls.get(removedEntity.id);
    if (fall) fall.last = {dimension: removedEntity.dimension.id, location: removedEntity.location};
  });
  // Registered before the runtime tick, so that commands see the block.
  system.runInterval(() => {
    for (const [id, fall] of [...falls]) {
      try { settle(id, fall); } catch (error) {
        falls.delete(id);
        console.warn(`[je2be] falling block ${fall.block.id}: ${error}`);
      }
    }
  }, 1);
}
