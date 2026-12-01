import { system, world, type Entity } from "@minecraft/server";
import type { EntityTransform, Position } from "../../core/src/runtime/context.ts";

export const javaUuidProperty = "je2be:java_uuid";
const standPitchProperty = "je2be:armor_stand_pitch";
const trackedStands = new Map<string, number>();
const pendingMotion = new Map<string, {tick: number; motion: Position}>();
const vector = ([x, y, z]: Position) => ({x, y, z});

export function javaUuid(entity: Entity): [number, number, number, number] | undefined {
  const value = entity.getDynamicProperty(javaUuidProperty);
  if (typeof value !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) return;
  const hex = value.replaceAll("-", "");
  return [0, 8, 16, 24].map(offset => parseInt(hex.slice(offset, offset + 8), 16) | 0) as [number, number, number, number];
}

function trackStand(entity: Entity) {
  if (entity.typeId !== "minecraft:armor_stand") return;
  const pitch = entity.getDynamicProperty(standPitchProperty);
  if (typeof pitch === "number" && pitch !== 0) trackedStands.set(entity.id, pitch);
}

export function trackEntityNbt() {
  world.afterEvents.entityLoad.subscribe(({entity}) => trackStand(entity));
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => {
    trackedStands.delete(removedEntityId);
    pendingMotion.delete(removedEntityId);
  });
  system.runInterval(() => {
    for (const [id, {tick}] of pendingMotion) if (tick !== system.currentTick) pendingMotion.delete(id);
    for (const [id, pitch] of trackedStands) {
      const entity = world.getEntity(id);
      if (!entity?.isValid) { trackedStands.delete(id); continue; }
      const rotation = entity.getRotation();
      if (rotation.x !== pitch) entity.setRotation({x: pitch, y: rotation.y});
    }
  }, 1);
}

export function entityRotation(entity: Entity) {
  const {x, y} = entity.getRotation();
  return {x: trackedStands.get(entity.id) ?? x, y};
}

export function entityMotion(entity: Entity): Position {
  const pending = pendingMotion.get(entity.id);
  if (pending?.tick === system.currentTick) return pending.motion;
  const {x, y, z} = entity.getVelocity();
  return [x, y, z];
}

export function applyTransform(entity: Entity, transform: EntityTransform): void {
  const {position, rotation, motion} = transform;
  const angles = rotation && {x: rotation[1], y: rotation[0]};
  if (position && !entity.tryTeleport(vector(position), {keepVelocity: true, ...(angles && {rotation: angles})})) {
    throw Error("entity teleport failed");
  }
  if (angles) {
    if (!position) entity.setRotation(angles);
    if (entity.typeId === "minecraft:armor_stand") {
      entity.setDynamicProperty(standPitchProperty, angles.x || undefined);
      if (angles.x) trackedStands.set(entity.id, angles.x);
      else trackedStands.delete(entity.id);
    }
  }
  if (motion) {
    entity.clearVelocity();
    entity.applyImpulse(vector(motion));
    // BDS applies the impulse in physics. Java can already read the latest write in the same command chain.
    pendingMotion.set(entity.id, {tick: system.currentTick, motion});
  }
}
