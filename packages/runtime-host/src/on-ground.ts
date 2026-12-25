import type { Entity, Vector3 } from "@minecraft/server";
import { isDisplayType } from "@je2be/core/host";

// Java's `OnGround` of the entities without physics (#1481). They never look at the ground: the flag keeps its saved
// value until a `tp` sets it. Bedrock reports `isOnGround` for the stand-ins even in the air.

/** `true` when set. Otherwise where the entity was last without the flag, so that a `tp` that no script sees shows too. */
const property = "je2be:on_ground";
/** Entities known to have the flag, which `tp` cannot change again. */
const grounded = new Set<string>();

const lacksPhysics = (typeId: string) => typeId === "je2be:marker" || typeId === "je2be:interaction" || isDisplayType(typeId);

/** Bedrock keeps positions as 32-bit floats. */
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-4, Math.abs(a) * 2.5e-7);

/** Write the flag of an entity that was just placed, or moved by something else than `tp`. */
export function holdOnGround(entity: Entity, value: boolean): void {
  if (value) grounded.add(entity.id);
  entity.setDynamicProperty(property, value || entity.location);
}

export function onGround(entity: Entity): boolean {
  if (!lacksPhysics(entity.typeId)) return entity.isOnGround;
  if (grounded.has(entity.id)) return true;
  const held = entity.getDynamicProperty(property);
  if (typeof held !== "object") return held === true;
  const {x, y, z} = entity.location, at: Vector3 = held;
  return !(same(at.x, x) && same(at.y, y) && same(at.z, z));
}

/** Java sets the flag on every entity that `tp` moves, even to where it already is. */
export function groundTeleported(entity: Entity): void {
  if (!grounded.has(entity.id) && lacksPhysics(entity.typeId)) holdOnGround(entity, true);
}

/** Move an entity without `tp`, which keeps the flag in Java. */
export function keepOnGround(entity: Entity, move: () => void): void {
  const before = grounded.has(entity.id) || !lacksPhysics(entity.typeId) || onGround(entity);
  move();
  if (!before) holdOnGround(entity, false);
}

export const forgetOnGround = (id: string): void => { grounded.delete(id); };
