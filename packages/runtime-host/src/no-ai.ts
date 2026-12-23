import { world, type Entity } from "@minecraft/server";
import { canStopType, javaEntityType, nbt } from "@je2be/core/host";
import type { FieldRead } from "./entity-state.ts";

// Java's `NoAI`, by setting the movement to 0 (#1179, #1295, docs/findings/04-Script-API/1295-noai-movement.md).

/** Whether the runtime reproduces `NoAI` on the entity (core features/entity/no-ai.ts). */
export const canStop = (entity: Entity): boolean => canStopType(javaEntityType(entity.typeId));

/**
 * Its presence is the Java flag; Bedrock saves both it and the movement of 0. It holds the movement when the flag was
 * set, but the release gives back the default, which can change meanwhile (a panda's personality comes after its
 * spawn). attributes.ts applies a changed `movement_speed` on top.
 */
const stoppedProperty = "je2be:no_ai_movement";

export const isStopped = (entity: Entity) => entity.getDynamicProperty(stoppedProperty) !== undefined;

/** The stopped entities this session has seen, to keep their movement at 0. */
const stopped = new Set<string>();

/** Java saves the flag only while it is set. */
export const readNoAi = (entity: Entity): FieldRead => isStopped(entity) ? {value: nbt.byte(1)} : {};

export function writeNoAi(entity: Entity, noAi: boolean): void {
  if (!canStop(entity)) throw Error(`NoAI: Bedrock cannot stop ${entity.typeId}`);
  if (isStopped(entity) === noAi) return;
  const movement = entity.getComponent("minecraft:movement");
  if (!movement) throw Error(`NoAI: ${entity.typeId} has no movement component`);
  const before = movement.currentValue;
  if (!movement.setCurrentValue(noAi ? 0 : movement.defaultValue)) throw Error("NoAI: Bedrock rejected the movement");
  entity.setDynamicProperty(stoppedProperty, noAi ? before : undefined);
  if (noAi) {
    stopped.add(entity.id);
    entity.clearVelocity();
  } else stopped.delete(entity.id);
}

/** Bedrock sets the movement back to its default when an effect begins or ends, and the mob walks again (#1295). */
function hold(entity: Entity): void {
  const movement = entity.getComponent("minecraft:movement");
  if (movement && movement.currentValue !== 0) movement.setCurrentValue(0);
}

export function trackStopped(): void {
  const note = (entity: Entity) => { if (entity.isValid && isStopped(entity)) stopped.add(entity.id); };
  world.afterEvents.entityLoad.subscribe(({entity}) => note(entity));
  const noteLoaded = () => {
    for (const id of ["overworld", "nether", "the_end"]) for (const entity of world.getDimension(id).getEntities()) note(entity);
  };
  world.afterEvents.worldLoad.subscribe(noteLoaded);
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { stopped.delete(removedEntityId); });
  world.afterEvents.effectAdd.subscribe(({entity}) => { if (stopped.has(entity.id) && entity.isValid) hold(entity); });
}

/** Run every tick. An entity in an unloaded chunk stays listed until it is removed. */
export function tickStopped(): void {
  for (const id of stopped) {
    const entity = world.getEntity(id);
    if (entity?.isValid) hold(entity);
  }
}
