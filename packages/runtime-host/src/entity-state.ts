import { EntityDamageCause, GameMode, world, type Entity, type Player } from "@minecraft/server";
import { javaEntityType, nbt, type EntityField, type EntityFieldUpdate, type NbtTag } from "@je2be/core/host";
import { randomUuid } from "./display.ts";
import { trackCopperGolems } from "./copper-golem.ts";
import { tickClouds, trackClouds } from "./clouds.ts";
import { ageClock } from "./age-clock.ts";
import { pickupDelay, readItemAge, setPickupDelay, tickItems, trackDroppedItems, writeItemAge } from "./dropped-item.ts";
import { javaUuid, javaUuidProperty } from "./entity-nbt.ts";
import { readMobAge, tickMobs, trackMobAge, writeMobAge } from "./mob-age.ts";
import { trackTraderLlamas } from "./trader-llamas.ts";
import type { RuntimeSession } from "./session.ts";

// Java NBT fields whose effect is kept by Bedrock components or events (#892, poc/entity-data-fields).

type StateField = Extract<EntityField, "Health" | "Invulnerable" | "Owner" | "Thrower" | "PickupDelay" | "Age">;
const stateFields: ReadonlySet<string> = new Set<StateField>(["Health", "Invulnerable", "Owner", "Thrower", "PickupDelay", "Age"]);
export const isStateField = (key: EntityField): key is StateField => stateFields.has(key);
/** `writable` marks a value that cannot be read until it is written. */
export type FieldRead = {value?: NbtTag} | {error: string; writable?: true};

const invulnerableProperty = "je2be:invulnerable";
const ownerProperty = "je2be:owner";
const throwerProperty = "je2be:thrower";

const isItem = (entity: Entity) => entity.typeId === "minecraft:item";
/** The pack's own types stand for Java entities that are not living, but Bedrock still gives them health. */
const stands = (entity: Entity) => entity.typeId.startsWith("je2be:");
const healthOf = (entity: Entity) => stands(entity) ? undefined : entity.getComponent("minecraft:health");

// ---- Java UUIDs ----

const uuidEntities = new Map<string, string>();
const uuidString = (entity: Entity) => {
  const value = entity.getDynamicProperty(javaUuidProperty);
  return typeof value === "string" ? value.toLowerCase() : undefined;
};
/** The Java UUID of an entity. Entities that did not come from the Java world get one when it is first read. */
export function ensureJavaUuid(entity: Entity): [number, number, number, number] {
  if (!javaUuid(entity)) entity.setDynamicProperty(javaUuidProperty, randomUuid());
  uuidEntities.set(uuidString(entity)!, entity.id);
  return javaUuid(entity)!;
}
function entityByUuid(uuid: string): Entity | undefined {
  const known = uuidEntities.get(uuid), cached = known === undefined ? undefined : world.getEntity(known);
  if (cached?.isValid && uuidString(cached) === uuid) return cached;
  uuidEntities.delete(uuid);
  for (const candidates of [() => world.getAllPlayers(), ...["overworld", "nether", "the_end"].map(id => () => world.getDimension(id).getEntities())]) {
    const found = candidates().find(entity => uuidString(entity) === uuid);
    if (found) { uuidEntities.set(uuid, found.id); return found; }
  }
}
const uuidTag = (parts: readonly number[]): NbtTag => ({type: "intArray", value: Int32Array.from(parts)});
const formatUuid = (parts: readonly number[]) => {
  const hex = parts.map(part => (part >>> 0).toString(16).padStart(8, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
};
const parseUuid = (uuid: string) => {
  const hex = uuid.replaceAll("-", "");
  return [0, 8, 16, 24].map(at => parseInt(hex.slice(at, at + 8), 16) | 0);
};
const held = (entity: Entity, property: string) => {
  const value = entity.getDynamicProperty(property);
  return typeof value === "string" ? value : undefined;
};

// ---- Owners ----

/** Java types that save `Owner` without a Bedrock owner a script can set. */
const ownerUnavailable = new Set(`
  area_effect_cloud evoker_fangs firework_rocket horse donkey mule llama trader_llama skeleton_horse zombie_horse camel camel_husk nautilus zombie_nautilus
`.trim().split(/\s+/).map(id => `minecraft:${id}`));

const tameOwner = (entity: Entity): {tamed: boolean; player?: Player | undefined; id?: string | undefined} | undefined => {
  const tamed = entity.getComponent("minecraft:is_tamed");
  if (tamed) return {tamed: true, player: tamed.tamedToPlayer, id: tamed.tamedToPlayerId};
  const tameable = entity.getComponent("minecraft:tameable");
  // `tame` reports its player here until the tick ends.
  return tameable && {tamed: tameable.isTamed, player: tameable.tamedToPlayer, id: tameable.tamedToPlayerId};
};

function readOwner(entity: Entity): FieldRead {
  const type = javaEntityType(entity.typeId);
  if (ownerUnavailable.has(type)) return {error: `unsupported entity NBT: Owner of ${type} is not exposed by the Bedrock entity API`};
  const projectile = entity.getComponent("minecraft:projectile"), tame = projectile ? undefined : tameOwner(entity);
  const owner = projectile?.owner ?? tame?.player;
  if (owner?.isValid) return {value: uuidTag(ensureJavaUuid(owner))};
  if (tame?.id) return {error: "unsupported entity NBT: Owner is unavailable while the owning player is offline"};
  const saved = projectile || tame || isItem(entity) ? held(entity, ownerProperty) : undefined;
  return saved ? {value: uuidTag(parseUuid(saved))} : {};
}

function writeOwner(entity: Entity, parts: readonly number[] | null): void {
  const uuid = parts ? formatUuid(parts) : undefined;
  const projectile = entity.getComponent("minecraft:projectile"), tame = projectile ? undefined : tameOwner(entity);
  if (projectile) {
    // The component accepts undefined, which its type only allows by omission.
    (projectile as {owner: Entity | undefined}).owner = uuid ? entityByUuid(uuid) : undefined;
  } else if (tame) {
    if (!uuid) {
      if (tame.tamed) throw Error("Owner: Bedrock cannot untame a mob");
      return;
    }
    const target = entityByUuid(uuid);
    if (tame.tamed) {
      if (tame.player && target?.id === tame.player.id) return;
      if (tame.id || target?.typeId === "minecraft:player") throw Error("Owner: Bedrock cannot change the owner of a tamed mob");
    } else if (target?.typeId === "minecraft:player") {
      if (!entity.getComponent("minecraft:tameable")!.tame(target as Player)) throw Error("Owner: Bedrock rejected the owner");
      entity.setDynamicProperty(ownerProperty, undefined);
      return;
    } else entity.triggerEvent("minecraft:on_tame"); // Tamed without a player; the Java owner is held below.
  } else if (!isItem(entity)) return; // Java accepts and ignores the field on other entities.
  entity.setDynamicProperty(ownerProperty, uuid);
}

/** Owners that only the Java UUID names: the thrower of an item and a mob that owns another. */
export function heldRelation(entity: Entity, relation: "origin" | "owner"): Entity | undefined {
  const uuid = relation === "owner" ? tameOwner(entity) && held(entity, ownerProperty)
    : isItem(entity) ? held(entity, throwerProperty) : undefined;
  return uuid ? entityByUuid(uuid) : undefined;
}

// ---- Fields ----

export function readStateField(entity: Entity, key: StateField): FieldRead {
  switch (key) {
    case "Health": {
      if (entity.typeId === "minecraft:armor_stand") return {error: "unsupported entity NBT: Health of armor stands differs (Java 20, Bedrock 6)"};
      if (isItem(entity)) return {error: "unsupported entity NBT: Health of dropped items is not exposed by the Bedrock entity API"};
      const health = healthOf(entity);
      return health ? {value: nbt.float(Math.fround(health.currentValue))} : {};
    }
    case "Invulnerable":
      if (entity.typeId === "minecraft:armor_stand" || !entity.getComponent("minecraft:health")) {
        return {error: `unsupported entity NBT: Invulnerable: Bedrock has no cancelable damage event for ${javaEntityType(entity.typeId)}`};
      }
      return {value: nbt.byte(entity.getDynamicProperty(invulnerableProperty) === true ? 1 : 0)};
    case "Owner": return readOwner(entity);
    case "Thrower": {
      const uuid = isItem(entity) ? held(entity, throwerProperty) : undefined;
      return uuid ? {value: uuidTag(parseUuid(uuid))} : {};
    }
    case "PickupDelay": {
      if (!isItem(entity)) return {};
      const delay = pickupDelay(entity);
      return delay === undefined
        ? {error: "unsupported entity NBT: PickupDelay: Bedrock does not expose the dropped item's own pickup delay", writable: true}
        : {value: nbt.short(delay)};
    }
    case "Age": return isItem(entity) ? readItemAge(entity) : readMobAge(entity);
  }
}

/** Mobs whose `Health` was set to 0 play their death for a second on Bedrock. Java selectors skip them at once. */
const dying = new Set<string>();
/** Players stay out: they keep their ID when they respawn, and `@a` finds dead ones in Java too. */
export const markDying = (entity: Entity): void => { if (entity.typeId !== "minecraft:player") dying.add(entity.id); };
export const isDying = (id: string): boolean => dying.size > 0 && dying.has(id);

/** `Owner` and `Age` come first because they can be refused, and no mob refuses both. */
export function applyStateFields(entity: Entity, {owner, thrower, pickupDelay: delay, age, invulnerable, health}: EntityFieldUpdate): void {
  if (owner !== undefined) writeOwner(entity, owner);
  if (age !== undefined) (isItem(entity) ? writeItemAge : writeMobAge)(entity, age);
  if (isItem(entity)) {
    if (thrower !== undefined) entity.setDynamicProperty(throwerProperty, thrower ? formatUuid(thrower) : undefined);
    if (delay !== undefined) setPickupDelay(entity, delay);
  }
  if (invulnerable !== undefined) entity.setDynamicProperty(invulnerableProperty, invulnerable || undefined);
  const component = health === undefined ? undefined : healthOf(entity);
  if (component) {
    const value = health === null ? component.effectiveMax : Math.max(component.effectiveMin, Math.min(component.effectiveMax, health!));
    component.setCurrentValue(value);
    if (value <= 0) markDying(entity);
  }
}

/** Java's damage types that reach an invulnerable entity are `generic_kill` and `out_of_world`, plus attacks by creative players. */
function bypassesInvulnerability(cause: EntityDamageCause, attacker: Entity | undefined): boolean {
  return cause === EntityDamageCause.selfDestruct || cause === EntityDamageCause.void
    || attacker?.typeId === "minecraft:player" && (attacker as Player).getGameMode() === GameMode.Creative;
}

/** The entity part of a Java tick that follows its functions. */
export function tickEntityAges(session: RuntimeSession): void {
  ageClock.tick++;
  tickItems(session);
  tickMobs();
  tickClouds();
}

export function trackEntityState(): void {
  trackDroppedItems();
  trackMobAge();
  trackTraderLlamas();
  trackClouds();
  trackCopperGolems();
  world.beforeEvents.entityHurt.subscribe(event => {
    if (event.hurtEntity.getDynamicProperty(invulnerableProperty) !== true) return;
    if (!bypassesInvulnerability(event.damageSource.cause, event.damageSource.damagingEntity)) event.cancel = true;
  });
  world.beforeEvents.entityItemPickup.subscribe(event => {
    const owner = held(event.item, ownerProperty);
    if ((pickupDelay(event.item) ?? 0) > 0 || owner && event.entity.typeId === "minecraft:player" && uuidString(event.entity) !== owner) event.cancel = true;
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => {
    dying.delete(removedEntityId);
  });
}
