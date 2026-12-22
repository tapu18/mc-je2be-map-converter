import { system, world, type Entity } from "@minecraft/server";
import type { Position } from "@je2be/core/host";

// Gravity of the summoned types that no component controls (#964, poc/summon-types). Bedrock pulls a dropped item and a shulker
// bullet and a falling block as Java does, before it moves them; an impulse of the same size cancels it for `NoGravity`. It pulls a trident by 0.1
// after the move, twice as hard as Java, so a summoned trident always gets the difference back.

const property = "je2be:lift";
const gravity: Record<string, {pull: number; java: number; first: boolean}> = {
  "minecraft:item": {pull: 0.04, java: 0.04, first: true}, "minecraft:shulker_bullet": {pull: 0.04, java: 0.04, first: true},
  "minecraft:falling_block": {pull: 0.04, java: 0.04, first: true},
  "minecraft:thrown_trident": {pull: 0.1, java: 0.05, first: false},
};
/** `tick` is when the entity last got its impulse. */
const lifted = new Map<string, {amount: number; first: boolean; tick: number; kick?: number}>();
/** A new item counts as standing on the ground until it moves up or down, and the ground slows it. So its first impulse is longer. */
const kick = 0.001;

export const canFloat = (entity: Entity): boolean => Object.hasOwn(gravity, entity.typeId);
export const floats = (entity: Entity): boolean => entity.getDynamicProperty(property) === true;

function track(entity: Entity): void {
  const rule = gravity[entity.typeId], saved = rule && entity.getDynamicProperty(property);
  if (!rule || typeof saved !== "boolean") return;
  const amount = saved ? rule.pull : rule.pull - rule.java;
  if (amount) lifted.set(entity.id, {amount, first: rule.first, tick: -1});
  else lifted.delete(entity.id);
}

/** Set `NoGravity`. The caller writes the motion afterwards, which includes the impulse of this tick. */
export function setFloating(entity: Entity, noGravity: boolean): void {
  entity.setDynamicProperty(property, noGravity);
  track(entity);
}

/** `to` replaces `from` and already has its properties and velocity. */
export function copyLift(from: Entity, to: Entity): void {
  const lift = lifted.get(from.id);
  if (lift) lifted.set(to.id, {...lift});
}

/** What the velocity holds for this tick's gravity, which is not part of Java's motion. */
function liftOf(entity: Entity): number {
  const lift = lifted.get(entity.id);
  return lift?.first && lift.tick === system.currentTick ? lift.amount : 0;
}

/** Java's vertical motion. What is left of two equal forces must not turn -0 into -1 when a command scales and floors it. */
export function verticalMotion(entity: Entity, y: number): number {
  const motion = y - liftOf(entity);
  return lifted.has(entity.id) && Math.abs(motion) < 1e-4 ? 0 : motion;
}

/** The impulse for a new motion in this tick. */
export function liftedImpulse(entity: Entity, [x, y, z]: Position): {x: number; y: number; z: number} {
  const lift = lifted.get(entity.id);
  if (!lift) return {x, y, z};
  lift.tick = system.currentTick;
  if (!lift.first) return {x, y, z};
  if (!y && entity.typeId === "minecraft:item") lift.kick = kick;
  return {x, y: y + lift.amount + (lift.kick ?? 0), z};
}

export function trackLift(): void {
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (entity.isValid) track(entity); });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { lifted.delete(removedEntityId); });
  // Registered before the runtime tick, so that commands see the motion with the impulse.
  system.runInterval(() => {
    for (const [id, lift] of lifted) {
      if (lift.tick === system.currentTick) continue;
      const entity = world.getEntity(id);
      if (!entity?.isValid) continue;
      const {x, y, z} = entity.getVelocity();
      // A trident that hit a block has no motion at all, and an impulse would pull it out.
      if (!lift.first && !x && !y && !z) continue;
      entity.applyImpulse({x: 0, y: lift.amount - (lift.kick ?? 0), z: 0});
      delete lift.kick;
      lift.tick = system.currentTick;
    }
  }, 1);
}
