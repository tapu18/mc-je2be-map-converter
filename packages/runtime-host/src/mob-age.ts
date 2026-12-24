import { system, world, type Entity } from "@minecraft/server";
import { javaEntityType, nbt } from "@je2be/core/host";
import { ageClock } from "./age-clock.ts";
import { attempt } from "./host-result.ts";
import { savedProperty, saveLeaving } from "./leaving.ts";
import type { FieldRead } from "./entity-state.ts";

// Java counts the `Age` of a mob towards 0: a baby has a negative one and an adult that bred a positive one.
// Bedrock keeps babies in a component group that events add and remove (#970, poc/entity-age).

const born = "minecraft:entity_born";
/** Java types that save `Age`, with the event that ends childhood on Bedrock. Without one the type has no usable baby. */
const growEvents = new Map<string, string | undefined>([
  ...`armadillo axolotl bee camel cat chicken cow donkey fox glow_squid goat happy_ghast hoglin horse llama mooshroom mule nautilus ocelot
    panda pig polar_bear sheep sniffer squid strider sulfur_cube trader_llama turtle villager wolf`
    .trim().split(/\s+/).map(id => [`minecraft:${id}`, "minecraft:ageable_grow_up"] as const),
  ["minecraft:dolphin", "ageable_grow_up"], ["minecraft:rabbit", "grow_up"],
  ["minecraft:skeleton_horse", undefined], ["minecraft:zombie_horse", undefined], ["minecraft:wandering_trader", undefined],
]);
/** Java types whose `Age` means something else. */
const otherAges = new Set(["minecraft:area_effect_cloud", "minecraft:experience_orb", "minecraft:tadpole"]);
/** Ticks after `entity_born` when Bedrock ends childhood by itself. */
const childhood = (entity: Entity) => entity.typeId === "minecraft:sniffer" ? 48000 : 24000;

const ageProperty = "je2be:mob_age";
const saveInterval = 200;
interface Growth {
  /** The age at the `ageClock` tick `at`. */
  age: number;
  at: number;
  /** The `system` tick of the last `entity_born`, or -Infinity when unknown. */
  born: number;
}
const growths = new Map<string, Growth>();

const ageOf = ({age, at}: Growth) => {
  const elapsed = ageClock.tick - at;
  return age < 0 ? Math.min(0, age + elapsed) : Math.max(0, age - elapsed);
};
function growthOf(entity: Entity): Growth | undefined {
  const growth = growths.get(entity.id);
  if (growth) return growth;
  const saved = savedProperty(entity, ageProperty);
  if (saved === undefined) return;
  const [age, native] = JSON.parse(saved) as [number, number | null];
  const loaded = {age, at: ageClock.tick, born: native === null ? -Infinity : system.currentTick - native};
  growths.set(entity.id, loaded);
  return loaded;
}
/** Nothing for an age of 0, the usual one. */
function encoded(growth: Growth): string | undefined {
  const age = ageOf(growth), native = system.currentTick - growth.born;
  return age ? JSON.stringify([age, Number.isFinite(native) ? native : null]) : undefined;
}
function save(entity: Entity, growth: Growth): void { entity.setDynamicProperty(ageProperty, encoded(growth)); }

/** A baby sulfur cube has no `is_baby`. To Java a tadpole is no baby (#1029). */
const nativeBaby = (entity: Entity) => entity.typeId !== "minecraft:tadpole" && !!(entity.getComponent("minecraft:is_baby") ?? entity.getComponent("minecraft:ageable"));
/** Events change the components only at the end of the tick, so the age the runtime wrote decides first. */
export function isBaby(entity: Entity): boolean {
  const growth = growthOf(entity);
  return growth ? ageOf(growth) < 0 : nativeBaby(entity);
}

/** Enough for the rarest outcome, about 3%, to fail once in a million spawns. */
const maxSpawns = 500;
/**
 * Spawns a mob of the wanted age (#1029). Bedrock's own spawn event picks a baby at random along with the variant and
 * the like, and another event would skip those, so an adult is spawned again until it is one. `undefined` leaves the
 * choice to Bedrock. `spawn` passes the event on; an unknown one is ignored.
 */
export function spawnAged(type: string, spawn: (event?: string) => Entity, baby: boolean | undefined): Entity {
  // The spawn event of an ocelot, which chooses nothing but the age, can add two kittens a tick later.
  if (baby === false && javaEntityType(type) === "minecraft:ocelot") return spawn("minecraft:ageable_grow_up");
  for (let count = 1; ; count++) {
    const entity = spawn(baby && count === 1 ? born : undefined);
    if (baby === undefined || nativeBaby(entity) === baby) return entity;
    if (count === maxSpawns) {
      console.warn(`[je2be] Age: Bedrock spawned no ${baby ? "baby" : "adult"} ${entity.typeId}`);
      return entity;
    }
    removeRiders(entity);
    entity.remove();
  }
}
/** Bedrock spawns some striders with a rider; Java does only without NBT. */
export function removeRiders(entity: Entity): void {
  for (const rider of entity.getComponent("minecraft:rideable")?.getRiders() ?? []) rider.remove();
}

export function readMobAge(entity: Entity): FieldRead {
  const type = javaEntityType(entity.typeId);
  if (otherAges.has(type)) return {error: `unsupported entity NBT: Age of ${type} is not exposed by the Bedrock entity API`};
  if (!growEvents.has(type)) return {};
  const growth = growthOf(entity);
  if (growth) return {value: nbt.int(ageOf(growth))};
  return nativeBaby(entity)
    ? {error: "unsupported entity NBT: Age: Bedrock does not expose the time until a baby grows up", writable: true}
    : {value: nbt.int(0)};
}

/** `spawned` is a mob of this tick, whose childhood on Bedrock begins now. */
export function writeMobAge(entity: Entity, age: number, spawned = false): void {
  const type = javaEntityType(entity.typeId);
  if (!growEvents.has(type)) return; // Java accepts and ignores the field on other entities.
  const before = isBaby(entity), after = age < 0, grow = growEvents.get(type);
  let start = spawned && before ? system.currentTick : growthOf(entity)?.born ?? -Infinity;
  if (before !== after) {
    if (!grow) throw Error(`Age: Bedrock cannot switch ${type} between baby and adult`);
    entity.triggerEvent(after ? born : grow);
    start = system.currentTick;
  }
  const growth = {age, at: ageClock.tick, born: start};
  growths.set(entity.id, growth);
  save(entity, growth);
}

function tickMob(id: string, growth: Growth): void {
  const now = system.currentTick, tick = ageClock.tick, age = ageOf(growth), adult = growth.age >= 0;
  const saves = (tick - growth.at) % saveInterval === 0;
  if (adult && age > 0 && !saves) return;
  const entity = world.getEntity(id);
  if (!entity?.isValid) return;
  const grown = () => {
    // Kept for one more tick, in which the components still say baby.
    const next = {age: 0, at: tick, born: growth.born};
    growths.set(id, next);
    save(entity, next);
  };
  if (adult) {
    save(entity, growth);
    if (age === 0) growths.delete(id);
  } else if (age === 0) {
    if (nativeBaby(entity)) entity.triggerEvent(growEvents.get(javaEntityType(entity.typeId))!);
    grown();
  } else if (now - growth.born > 2 && !nativeBaby(entity)) {
    // Bedrock ended childhood: by its own clock, which Java outlives, or because the mob was fed.
    if (now - growth.born < childhood(entity) - saveInterval) return grown();
    entity.triggerEvent(born);
    growth.born = now;
    save(entity, growth);
  } else if (saves) save(entity, growth);
}

/** Runs after `ageClock` advanced at the end of a runtime tick. */
export function tickMobs(): void {
  for (const [id, growth] of growths) {
    const result = attempt(() => tickMob(id, growth));
    if (result.ok) continue;
    // Nothing here may stop the runtime.
    growths.delete(id);
    console.warn(`[je2be] Age: could not update a mob: ${result.error.message}`);
  }
}

export function trackMobAge(): void {
  world.afterEvents.entityLoad.subscribe(({entity}) => { if (entity.isValid) growthOf(entity); });
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    const growth = growths.get(removedEntity.id), value = growth && encoded(growth);
    // The tick that reached 0 has saved it.
    if (value) saveLeaving(removedEntity, ageProperty, value);
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { growths.delete(removedEntityId); });
}
