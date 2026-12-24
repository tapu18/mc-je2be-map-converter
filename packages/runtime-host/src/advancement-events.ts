import { EquipmentSlot, system, type Entity, type EntityDamageSource, type ItemStack, type Player } from "@minecraft/server";
import { dimensionId, javaEntityType, type AdvancementEvent, type RuntimeEntity, type TriggerItem } from "@je2be/core/host";
import { predicateComponents } from "./item-nbt.ts";

// What advancement events hold, read from Bedrock for game events (advancement-triggers.ts) and commands (command-events.ts).

export function entity(e: Entity): RuntimeEntity {
  const {x, y, z} = e.location, rotation = e.getRotation();
  return {id: e.id, ...(e.typeId === "minecraft:player" && {name: (e as Player).name}), type: javaEntityType(e.typeId),
    tags: e.getTags(), position: [x, y, z], rotation: [rotation.y, rotation.x], dimension: dimensionId(e.dimension.id), eyeHeight: 1.62};
}
/** Components are read only when a criterion tests them: an inventory change passes every slot. */
export const item = (s?: ItemStack): TriggerItem | undefined => s ? {id: s.typeId, count: s.amount, max: s.maxAmount, get components() { return predicateComponents(s); }} : undefined;

/** A Java player keeps the credit for a kill for 100 ticks after the last hit, whatever deals the final damage. */
const creditTicks = 100;
const credits = new Map<string, {player: Player; tick: number}>();
export function creditHit(victim: Entity, player: Player): void {
  credits.delete(victim.id);
  credits.set(victim.id, {player, tick: system.currentTick});
  // Insertion order is hit order.
  for (const [id, {tick}] of credits) {
    if (system.currentTick - tick <= creditTicks) break;
    credits.delete(id);
  }
}
/** The entities that a player has hit recently. */
export const credited = (): string[] => [...credits.keys()];
export function creditedPlayer(victim: Entity, attacker: Entity | undefined): Player | undefined {
  const credit = credits.get(victim.id);
  credits.delete(victim.id);
  if (attacker?.typeId === "minecraft:player") return attacker as Player;
  return credit && credit.player.isValid && system.currentTick - credit.tick <= creditTicks ? credit.player : undefined;
}

/** A projectile is gone when the after events of its hit arrive, so it is read in the before event (#667). */
export const hits = new Map<string, {projectile: RuntimeEntity; owner: Entity | undefined; tick: number}>();
/** Who caused the damage. BDS names a snowball itself as the attacker; Java names its owner. */
export function attackerOf({damagingEntity, damagingProjectile}: EntityDamageSource): Entity | undefined {
  const attacker = damagingProjectile && damagingEntity?.id === damagingProjectile.id
    ? hits.get(damagingProjectile.id)?.owner : damagingEntity;
  return attacker?.isValid ? attacker : undefined;
}
export function damage(source: EntityDamageSource): Pick<AdvancementEvent, "source" | "direct"> {
  const attacker = attackerOf(source), projectile = source.damagingProjectile;
  const direct = !projectile ? attacker && entity(attacker) : hits.get(projectile.id)?.projectile;
  return {...(attacker && {source: entity(attacker)}), ...(direct && {direct})};
}

export const sameStack = (a?: ItemStack, b?: ItemStack) => a?.typeId === b?.typeId && a?.amount === b?.amount
  && a?.getComponent("minecraft:durability")?.damage === b?.getComponent("minecraft:durability")?.damage;

/** What a player carries, as `inventory_changed` counts it: the container slots by index, then armor and offhand. */
export function carried(player: Player): (ItemStack | undefined)[] {
  const container = player.getComponent("minecraft:inventory")!.container, equipment = player.getComponent("minecraft:equippable");
  return [...Array.from({length: container.size}, (_, slot) => container.getItem(slot)),
    ...[EquipmentSlot.Feet, EquipmentSlot.Legs, EquipmentSlot.Chest, EquipmentSlot.Head, EquipmentSlot.Offhand].map(slot => equipment?.getEquipment(slot))];
}
/**
 * The Java 26.3 scenario measures 43 total slots with ordinary equipment empty.
 * The two slots beyond main inventory, armor and offhand have no projection here.
 */
export const inventoryOf = (stacks: readonly (ItemStack | undefined)[]): (TriggerItem | undefined)[] => [...stacks.map(item), undefined, undefined];
