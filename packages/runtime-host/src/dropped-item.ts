import { EntityInitializationCause, system, world, type Entity } from "@minecraft/server";
import { nbt } from "@je2be/core/host";
import { ageClock } from "./age-clock.ts";
import { copyLift } from "./lift.ts";
import { attempt } from "./host-result.ts";
import type { FieldRead } from "./entity-state.ts";
import type { RuntimeSession } from "./session.ts";

// The counters of dropped items that no script API exposes: `PickupDelay` (#892) and `Age` (#970, poc/entity-age).

const isItem = (entity: Entity) => entity.typeId === "minecraft:item";

// ---- Pickup delay ----

const pickupProperty = "je2be:pickup_delay";
/** Java never counts this delay down. */
const neverPickup = 32767;
const pickupDelays = new Map<string, number>();

export function pickupDelay(entity: Entity): number | undefined {
  const tracked = pickupDelays.get(entity.id);
  if (tracked !== undefined) return tracked;
  const saved = entity.getDynamicProperty(pickupProperty);
  if (typeof saved !== "number") return;
  pickupDelays.set(entity.id, saved);
  return saved;
}

export function setPickupDelay(entity: Entity, ticks: number): void {
  pickupDelays.set(entity.id, ticks);
  entity.setDynamicProperty(pickupProperty, ticks);
}

// ---- Age ----

const ageProperty = "je2be:item_age";
/** Both editions remove an item at this age. */
const lifetime = 6000;
/** Java neither counts up nor removes an item with this age. */
const frozen = -32768;
/** Bedrock's own clock cannot be changed, so an item that must outlive it is spawned again this long before its end. */
const respawnMargin = 200;
/** A crash loses at most this much of the counters. Unloading and stopping save them exactly. */
const saveInterval = 200;

interface Life {
  /** The `system` tick when Bedrock's own age was 0, or -Infinity when unknown. */
  born: number;
  /** The `ageClock` tick when the Java age was 0, `frozen`, or undefined when unknown. */
  zero: number | typeof frozen | undefined;
  /** Whether a command wrote the age. The runtime ends only the lives it changed. */
  written?: true;
  failed?: true;
}
const lives = new Map<string, Life>();

const ageOf = ({zero}: Life) => zero === undefined || zero === frozen ? zero : ageClock.tick - zero;
const zeroFor = (age: number) => age === frozen ? frozen : ageClock.tick - age;
const newborn = (): Life => ({born: system.currentTick, zero: ageClock.tick});

function restored(entity: Entity): Life | undefined {
  const saved = entity.getDynamicProperty(ageProperty);
  if (typeof saved !== "string") return;
  const [native, age, managed] = JSON.parse(saved) as [number | null, number | null, boolean];
  return {
    born: native === null ? -Infinity : system.currentTick - native, zero: age === null ? undefined : zeroFor(age),
    ...(managed && {written: true}),
  };
}
function save(entity: Entity, life: Life): void {
  const native = system.currentTick - life.born;
  entity.setDynamicProperty(ageProperty, JSON.stringify([Number.isFinite(native) ? native : null, ageOf(life) ?? null, life.written === true]));
}
/** An item is created before its spawn event, so one that is not tracked yet is new. */
function lifeOf(entity: Entity): Life {
  let life = lives.get(entity.id);
  if (!life) lives.set(entity.id, life = restored(entity) ?? newborn());
  return life;
}

/** Count the age of an item from the tick that summoned it, not from its spawn event. */
export function startItemAge(entity: Entity): void { lifeOf(entity); }

export function readItemAge(entity: Entity): FieldRead {
  const age = ageOf(lifeOf(entity));
  return age === undefined
    ? {error: "unsupported entity NBT: Age: the item was dropped before the runtime could count its age", writable: true}
    : {value: nbt.short(age)};
}

export function writeItemAge(entity: Entity, value: number): void {
  const life = lifeOf(entity);
  life.zero = zeroFor(value << 16 >> 16);
  life.written = true;
  save(entity, life);
}

/** Replace an item by an equal one whose Bedrock clock starts again. Only the entity ID changes. */
function respawn(item: Entity, life: Life, session: RuntimeSession): void {
  const stack = item.getComponent("minecraft:item")!.itemStack;
  const copy = item.dimension.spawnItem(stack, item.location);
  try {
    copy.clearVelocity();
    copy.applyImpulse(item.getVelocity());
    copy.setRotation(item.getRotation());
    copy.nameTag = item.nameTag;
    for (const tag of item.getTags()) copy.addTag(tag);
    for (const id of item.getDynamicPropertyIds()) copy.setDynamicProperty(id, item.getDynamicProperty(id));
    copyLift(item, copy);
    const delay = pickupDelay(item);
    if (delay !== undefined) setPickupDelay(copy, delay);
    for (const objective of world.scoreboard.getObjectives()) {
      if (!item.scoreboardIdentity || !objective.hasParticipant(item)) continue;
      const score = objective.getScore(item);
      if (score !== undefined) objective.setScore(copy, score);
    }
    const {scores} = session.state;
    for (const id of scores.objectives.keys()) {
      const score = scores.get(item.id, id);
      if (score === undefined) continue;
      scores.set(copy.id, id, score);
      scores.removeScore(item.id, id);
    }
    const next: Life = {...life, born: system.currentTick};
    lives.set(copy.id, next);
    save(copy, next);
  } catch (error) {
    lives.delete(copy.id);
    copy.remove();
    throw error;
  }
  lives.delete(item.id);
  item.remove();
}

/** Runs after `ageClock` advanced at the end of a runtime tick. An item survives the tick that wrote its age, as in Java. */
export function tickItems(session: RuntimeSession): void {
  for (const [id, life] of [...lives]) {
    const native = system.currentTick - life.born, age = ageOf(life);
    const ends = life.written && age !== undefined && age >= lifetime;
    const renew = !ends && life.written && age !== undefined && age < native && native >= lifetime - respawnMargin;
    if (!ends && !renew && (ageClock.tick - (Number(life.zero) || 0)) % saveInterval !== 0) continue;
    const result = attempt(() => {
      const item = world.getEntity(id);
      if (!item?.isValid) return;
      if (ends) item.remove();
      else if (renew) respawn(item, life, session);
      else save(item, life);
    });
    // The next tick tries again: nothing here may stop the runtime.
    if (!result.ok && !life.failed) {
      console.warn(`[je2be] Age: could not update a dropped item: ${result.error.message}`);
      life.failed = true;
    }
  }
}

export function trackDroppedItems(): void {
  world.afterEvents.entitySpawn.subscribe(({entity, cause}) => {
    if (!entity.isValid || !isItem(entity) || lives.has(entity.id)) return;
    lives.set(entity.id, restored(entity) ?? (cause === EntityInitializationCause.Loaded ? {born: -Infinity, zero: undefined} : newborn()));
  });
  // Counters saved before a restart continue when the item loads.
  world.afterEvents.entityLoad.subscribe(({entity}) => {
    if (!entity.isValid || !isItem(entity)) return;
    pickupDelay(entity);
    if (!lives.has(entity.id)) lives.set(entity.id, restored(entity) ?? {born: -Infinity, zero: undefined});
  });
  // Raised for unloading and for stopping the server, and what it writes is saved.
  world.beforeEvents.entityRemove.subscribe(({removedEntity}) => {
    const life = lives.get(removedEntity.id);
    if (life) save(removedEntity, life);
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => {
    pickupDelays.delete(removedEntityId);
    lives.delete(removedEntityId);
  });
  system.runInterval(() => {
    for (const [id, delay] of pickupDelays) {
      if (delay <= 0 || delay === neverPickup) continue;
      pickupDelays.set(id, delay - 1);
      if (delay === 1 || delay % 20 === 0) world.getEntity(id)?.setDynamicProperty(pickupProperty, delay - 1);
    }
  }, 1);
}
