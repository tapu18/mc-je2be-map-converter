import { system, world, type Entity } from "@minecraft/server";

// What `beforeEvents.entityRemove` writes to an entity is sometimes not saved when its chunk unloads: 1 to 11 of 1800 items came
// back with the value written before (#1267, poc/entity-age). The world keeps a copy until the entity returns.

const prefix = "je2be:left:";
type Saved = string | number;
let copies: Map<string, Saved> | undefined;
/** Read once, because every lookup of an entity without a counter asks for its copy. */
function kept(): Map<string, Saved> {
  if (copies) return copies;
  const found = new Map<string, Saved>();
  for (const key of world.getDynamicPropertyIds()) {
    const value = key.startsWith(prefix) ? world.getDynamicProperty(key) : undefined;
    if (typeof value === "string" || typeof value === "number") found.set(key, value);
  }
  return copies = found;
}
const keyOf = (id: string, property: string) => `${prefix}${id}:${property}`;
function forget(key: string): void {
  if (kept().delete(key)) world.setDynamicProperty(key, undefined);
}

/** Entities that left in this tick, with the place whose chunk tells whether they were unloaded or ended. */
const leaving = new Map<string, () => boolean>();
function sweep(): void {
  for (const [key, ended] of leaving) if (ended()) forget(key);
  leaving.clear();
}

/** Save a value from `beforeEvents.entityRemove`. */
export function saveLeaving(entity: Entity, property: string, value: Saved): void {
  entity.setDynamicProperty(property, value);
  const key = keyOf(entity.id, property), {dimension, location: {x, z}} = entity;
  kept().set(key, value);
  world.setDynamicProperty(key, value);
  if (!leaving.size) system.run(sweep);
  // The height does not matter, and the void has none. An entity that ended leaves its chunk behind. One in a chunk that is already back has used its copy.
  leaving.set(key, () => dimension.isChunkLoaded({x, y: 0, z}));
}

/** The saved value of an entity, if it has the given type. A copy from its last unloading comes first and moves back to the entity. */
export function savedProperty(entity: Entity, property: string, type?: "string"): string | undefined;
export function savedProperty(entity: Entity, property: string, type: "number"): number | undefined;
export function savedProperty(entity: Entity, property: string, type: "string" | "number" = "string"): Saved | undefined {
  const key = keyOf(entity.id, property), copy = kept().get(key);
  if (copy !== undefined && typeof copy === type) {
    entity.setDynamicProperty(property, copy);
    forget(key);
    return copy;
  }
  const saved = entity.getDynamicProperty(property);
  return typeof saved === type ? saved as Saved : undefined;
}
