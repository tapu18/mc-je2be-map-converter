import type { Entity } from "@minecraft/server";
import { canStopType, javaEntityType, nbt } from "@je2be/core/host";
import type { FieldRead } from "./entity-state.ts";

// Java's `NoAI`, by setting the movement to 0 (#1179, #1295, docs/findings/04-Script-API/1295-noai-movement.md).

/** Whether the runtime reproduces `NoAI` on the entity (core features/entity/no-ai.ts). */
export const canStop = (entity: Entity): boolean => canStopType(javaEntityType(entity.typeId));

/** Holds the movement to give back, so its presence is the Java flag. Bedrock saves both it and the movement of 0. */
const stoppedProperty = "je2be:no_ai_movement";

export const isStopped = (entity: Entity) => entity.getDynamicProperty(stoppedProperty) !== undefined;

/** Java saves the flag only while it is set. */
export const readNoAi = (entity: Entity): FieldRead => isStopped(entity) ? {value: nbt.byte(1)} : {};

export function writeNoAi(entity: Entity, noAi: boolean): void {
  if (!canStop(entity)) throw Error(`NoAI: Bedrock cannot stop ${entity.typeId}`);
  if (isStopped(entity) === noAi) return;
  const movement = entity.getComponent("minecraft:movement");
  if (!movement) throw Error(`NoAI: ${entity.typeId} has no movement component`);
  const saved = entity.getDynamicProperty(stoppedProperty), before = movement.currentValue;
  if (!movement.setCurrentValue(noAi ? 0 : typeof saved === "number" ? saved : movement.defaultValue)) throw Error("NoAI: Bedrock rejected the movement");
  entity.setDynamicProperty(stoppedProperty, noAi ? before : undefined);
  if (noAi) entity.clearVelocity();
}
