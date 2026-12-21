import { type EntityDamageCause, GameMode, ItemStack, system, world, type Entity, type Player, type Vector3 } from "@minecraft/server";
import { damageType, isProjectileDamage, scaleDamage, type DamageRequest, type DamageType, type Difficulty, type ExecutionResult } from "@je2be/core/host";
import { hasVirtualInvisibility } from "./entity-nbt.ts";
import { isDying, markDying } from "./entity-state.ts";
import { killEntity } from "./kill.ts";

// Java's `damage` on Bedrock entities (#962). Measured on both sides by poc/damage: applyDamage gives Java's numbers for
// armor, resistance, absorption and the cooldown once the cause fits; what it leaves out is done here.

/** Ticks after a hit in which only the part of a larger hit counts. The same in both editions. */
const COOLDOWN = 10;
const hits = new Map<string, {tick: number; amount: number}>();
const recentHit = (entity: Entity) => {
  const hit = hits.get(entity.id);
  return hit && system.currentTick - hit.tick < COOLDOWN ? hit : undefined;
};
/** The hit seen while `applyDamage` runs. It returns true even for a hit that the cooldown absorbed, which raises no event. */
let landed: {id: string; event?: {cancel: boolean}; full: boolean} | undefined;
/** Whether the hit an event reports comes from `damageEntity`. */
export const hurtByCommand = (entity: Entity) => landed?.id === entity.id;

const isPlayer = (entity: Entity): entity is Player => entity.typeId === "minecraft:player";
/** The pack's own types stand for Java entities that are not living, but Bedrock still gives them health. */
const living = (entity: Entity) => !entity.typeId.startsWith("je2be:") && entity.getComponent("minecraft:health") !== undefined;
const untouchable = (player: Player) => [GameMode.Creative, GameMode.Spectator].includes(player.getGameMode());
const fire: ReadonlySet<string> = new Set(["fire", "fireTick", "lava", "magma"]);

const succeed: ExecutionResult = {success: true, result: 1};
const immune: ExecutionResult = {success: false, error: "target is invulnerable to the given damage"};

export function trackDamage(): void {
  world.beforeEvents.entityHurt.subscribe(event => {
    const {id} = event.hurtEntity, full = !recentHit(event.hurtEntity);
    if (landed?.id === id) landed = {id, event, full};
    // `Invulnerable` has already cancelled the event here: its listener comes first (main.ts).
    if (full && !event.cancel) hits.set(id, {tick: system.currentTick, amount: event.damage});
  });
  world.afterEvents.entityRemove.subscribe(({removedEntityId}) => { hits.delete(removedEntityId); });
}

type Source = {direct?: Entity | undefined; causing?: Entity | undefined; from?: Vector3 | undefined};

/** Horizontal push away from `from`, like Java's knockback of 0.4. */
function push(entity: Entity, from: Vector3): void {
  const {x, z} = entity.location, away = {x: x - from.x, z: z - from.z}, length = Math.hypot(away.x, away.z);
  if (length < 1e-4) return;
  entity.applyKnockback({x: away.x / length * KNOCKBACK, z: away.z / length * KNOCKBACK}, 0.4);
}
/** BDS halves the horizontal strength that `applyKnockback` takes. */
const KNOCKBACK = 0.8;

function hurtLiving(entity: Entity, type: DamageType, {type: id, amount}: DamageRequest, {direct, causing, from}: Source): ExecutionResult {
  const health = entity.getComponent("minecraft:health")!;
  if (health.currentValue <= 0 || isDying(entity.id)) return immune;
  // Bedrock's entity attackers cannot be the pack's stand-ins, which it would take for mobs.
  const attacker = causing && !causing.typeId.startsWith("je2be:") ? causing : undefined;
  const projectile = isProjectileDamage(id) && direct?.getComponent("minecraft:projectile") ? direct : undefined;
  if (isPlayer(entity)) {
    // Bedrock scales the damage of a mob that attacks, but not explosions without one or the projectiles of a mob.
    const mob = causing !== undefined && living(causing) && !isPlayer(causing);
    if (type.alwaysScales ? !mob : mob && projectile) amount = scaleDamage(amount, world.getDifficulty().toLowerCase() as Difficulty);
    if (amount === 0) return immune;
    if (untouchable(entity)) {
      if (!type.bypassesInvulnerability) return immune;
      // BDS refuses to hurt these players, whom Java's void damage reaches.
      const last = recentHit(entity);
      if (last && amount <= last.amount) return immune;
      hits.set(entity.id, {tick: last?.tick ?? system.currentTick, amount});
      health.setCurrentValue(Math.max(0, health.currentValue - (amount - (last?.amount ?? 0))));
      return succeed;
    }
  }
  // Java accepts this on mobs and changes nothing; BDS refuses it.
  if (amount === 0) {
    if (recentHit(entity)) return immune;
    hits.set(entity.id, {tick: system.currentTick, amount});
    return succeed;
  }
  const velocity = entity.getVelocity();
  landed = {id: entity.id, full: false};
  try {
    entity.applyDamage(amount, projectile ? {damagingProjectile: projectile, ...(attacker && attacker !== projectile && {damagingEntity: attacker})}
      : {cause: type.cause as EntityDamageCause, ...(attacker && {damagingEntity: attacker})});
    const {event, full} = landed;
    if (!event || event.cancel) return immune;
    if (!entity.isValid) return succeed;
    if (health.currentValue <= 0) {
      markDying(entity);
      return succeed;
    }
    const origin = type.noKnockback ? undefined : from ?? direct?.location;
    // Bedrock pushes the target away from the attacker, whatever the type and the position are.
    if (full && (attacker || projectile) && (!origin || from || direct !== (projectile ?? attacker))) {
      entity.clearVelocity();
      if (!isPlayer(entity)) entity.applyImpulse(velocity);
      if (origin) push(entity, origin);
    } else if (full && origin && !attacker && !projectile) push(entity, origin);
    return succeed;
  } finally { landed = undefined; }
}

const standHits = new Map<string, number>();
/** Java breaks an armor stand at once, on a second hit within 5 ticks, or not at all. */
function hurtArmorStand(stand: Entity, type: DamageType, causing: Entity | undefined): ExecutionResult {
  if (type.armorStand === "remove") { stand.remove(); return immune; }
  if (!type.armorStand || hasVirtualInvisibility(stand)) return immune;
  // Bedrock's kill drops what the stand wears, but not the stand.
  if (type.armorStand === "explode") { stand.runCommand("kill @s"); return immune; }
  const mode = causing && isPlayer(causing) ? causing.getGameMode() : undefined;
  if (mode === GameMode.Adventure || mode === GameMode.Spectator) return immune;
  if (mode === GameMode.Creative) { killEntity(stand); return succeed; }
  const last = standHits.get(stand.id);
  if (type.armorStand === "hit" && (last === undefined || system.currentTick - last > 5)) {
    standHits.set(stand.id, system.currentTick);
    return succeed;
  }
  standHits.delete(stand.id);
  const item = new ItemStack("minecraft:armor_stand");
  if (stand.nameTag) item.nameTag = stand.nameTag;
  stand.dimension.spawnItem(item, stand.location);
  stand.runCommand("kill @s");
  return succeed;
}

const objectDamage = "je2be:object_damage";
/** Items and experience orbs have 5 health, which Java keeps as a whole number. */
function hurtObject(entity: Entity, amount: number): ExecutionResult {
  const held = entity.getDynamicProperty(objectDamage), health = Math.trunc(5 - (typeof held === "number" ? held : 0) - amount);
  if (health <= 0) entity.remove();
  else if (amount) entity.setDynamicProperty(objectDamage, 5 - health);
  return succeed;
}

export function damageEntity(id: string, request: DamageRequest): ExecutionResult {
  const find = (entityId: string | undefined) => {
    const entity = entityId === undefined ? undefined : world.getEntity(entityId);
    if (entityId !== undefined && !entity?.isValid) throw Error(`entity ${entityId} is unavailable`);
    return entity;
  };
  const entity = find(id)!, type = damageType(request.type)!;
  const source = {direct: find(request.direct), causing: find(request.causing), from: request.from && {x: request.from[0], y: request.from[1], z: request.from[2]}};
  switch (entity.typeId) {
    case "minecraft:armor_stand": return hurtArmorStand(entity, type, source.causing);
    case "minecraft:item": case "minecraft:xp_orb": return hurtObject(entity, request.amount);
    case "minecraft:ender_crystal": if (fire.has(type.cause)) return immune;
  }
  if (living(entity)) return hurtLiving(entity, type, request, source);
  if (entity.typeId.startsWith("je2be:")) return immune;
  // Boats, minecarts and end crystals take any hit in Java, even one of 0. BDS refuses projectiles and the like.
  return entity.applyDamage(Math.max(request.amount, 1), {cause: type.cause as EntityDamageCause}) ? succeed : immune;
}
