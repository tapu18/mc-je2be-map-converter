import { world, type Entity } from "@minecraft/server";
import { entityUuid, type NbtCompound } from "@je2be/core/host";
import { javaUuid, javaUuidProperty } from "./entity-nbt.ts";
import { probeHooks } from "./probe-hooks.ts";

export const randomUuid = () => "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
  const r = Math.floor(Math.random() * 16);
  return (c === "x" ? r : (r & 3) | 8).toString(16);
});

/** Where a Java UUID was last found. Only a hint: the entity is asked again on every use, so an old entry does no harm. */
const uuidEntities = new Map<string, string>();
export const uuidString = (entity: Entity) => {
  const value = entity.getDynamicProperty(javaUuidProperty);
  return typeof value === "string" ? value.toLowerCase() : undefined;
};

/** The Java UUID of an entity. Entities that did not come from the Java world get one when it is first read. */
export function ensureJavaUuid(entity: Entity): [number, number, number, number] {
  if (!javaUuid(entity)) entity.setDynamicProperty(javaUuidProperty, randomUuid());
  uuidEntities.set(uuidString(entity)!, entity.id);
  return javaUuid(entity)!;
}

/** After a `kill`, BE still finds a marker by its ID in the same tick but no longer lists it, and its UUID is free (#1509). */
const isListed = (entity: Entity) => entity.dimension.getEntities({type: entity.typeId, location: entity.location, maxDistance: 1})
  .some(({id}) => id === entity.id);

function searchUuid(uuid: string): Entity | undefined {
  for (const candidates of [() => world.getAllPlayers(), ...["overworld", "nether", "the_end"].map(id => () => world.getDimension(id).getEntities())]) {
    const found = candidates().find(entity => uuidString(entity) === uuid);
    if (found) return found;
  }
}

/** The loaded entity with this Java UUID. All entities are searched unless it is still where it was last found. */
export function entityByUuid(uuid: string): Entity | undefined {
  const known = uuidEntities.get(uuid), cached = known === undefined ? undefined : world.getEntity(known);
  if (cached?.isValid && uuidString(cached) === uuid && isListed(cached)) {
    probeHooks.reuse?.hit("java uuid", uuid, cached.id, () => searchUuid(uuid)?.id);
    return cached;
  }
  const found = searchUuid(uuid);
  if (found) uuidEntities.set(uuid, found.id); else uuidEntities.delete(uuid);
  return found;
}

/**
 * The Java UUID for a summon. One that the command names must be unused in every dimension; a random one is not searched
 * for, since that would read a property of every entity on each summon (#1509).
 */
export function summonUuid(initial: NbtCompound, uuid = entityUuid(initial)): string {
  if (uuid === undefined) return randomUuid();
  if (entityByUuid(uuid.toLowerCase())) throw Error("an entity with this Java UUID already exists");
  return uuid;
}
