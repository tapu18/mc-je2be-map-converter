import { recordInteraction } from "./interaction.ts";
import { system, world, EntityHealCause, EquipmentSlot, type Entity, type EntityDamageSource, type ItemStack, type Player, type PlayerInventoryItemChangeAfterEvent } from "@minecraft/server";
import { advancementGrants, isConsumableItem, isUsableBlock, javaEntityType, dimensionId, type AdvancementEvent, type TriggerItem, type RuntimeEntity } from "@je2be/core/host";
import type { RuntimeSession } from "./host.ts";
import type { StartupQueue } from "./startup-queue.ts";
import { throwOnBudget, tickDeadline } from "./tick-budget.ts";
import { predicateComponents } from "./item-nbt.ts";

function entity(e: Entity): RuntimeEntity {
  const {x, y, z} = e.location, rotation = e.getRotation();
  return {id: e.id, ...(e.typeId === "minecraft:player" && {name: (e as Player).name}), type: javaEntityType(e.typeId),
    tags: e.getTags(), position: [x, y, z], rotation: [rotation.y, rotation.x], dimension: dimensionId(e.dimension.id), eyeHeight: 1.62};
}
/** Components are read only when a criterion tests them: an inventory change passes every slot. */
const item = (s?: ItemStack): TriggerItem | undefined => s ? {id: s.typeId, count: s.amount, max: s.maxAmount, get components() { return predicateComponents(s); }} : undefined;

/** A Java player keeps the credit for a kill for 100 ticks after the last hit, whatever deals the final damage. */
const creditTicks = 100;
const credits = new Map<string, {player: Player; tick: number}>();
function creditHit(victim: Entity, player: Player): void {
  credits.delete(victim.id);
  credits.set(victim.id, {player, tick: system.currentTick});
  // Insertion order is hit order.
  for (const [id, {tick}] of credits) {
    if (system.currentTick - tick <= creditTicks) break;
    credits.delete(id);
  }
}
function creditedPlayer(victim: Entity, attacker: Entity | undefined): Player | undefined {
  const credit = credits.get(victim.id);
  credits.delete(victim.id);
  if (attacker?.typeId === "minecraft:player") return attacker as Player;
  return credit && credit.player.isValid && system.currentTick - credit.tick <= creditTicks ? credit.player : undefined;
}

/** A projectile is gone when the after events of its hit arrive, so it is read in the before event (#667). */
const hits = new Map<string, {projectile: RuntimeEntity; owner: Entity | undefined; tick: number}>();
/** Who caused the damage. BDS names a snowball itself as the attacker; Java names its owner. */
function attackerOf({damagingEntity, damagingProjectile}: EntityDamageSource): Entity | undefined {
  const attacker = damagingProjectile && damagingEntity?.id === damagingProjectile.id
    ? hits.get(damagingProjectile.id)?.owner : damagingEntity;
  return attacker?.isValid ? attacker : undefined;
}
function damage(source: EntityDamageSource): Pick<AdvancementEvent, "source" | "direct"> {
  const attacker = attackerOf(source), projectile = source.damagingProjectile;
  const direct = !projectile ? attacker && entity(attacker) : hits.get(projectile.id)?.projectile;
  return {...(attacker && {source: entity(attacker)}), ...(direct && {direct})};
}

/** The tick of each player's last action that can wear the held item. The inventory event of the wear follows in the same tick (#897). */
const actions = new Map<string, number>();
/** Bedrock has no durability event: a held item that is more damaged, or gone near its end, right after an action of the player. */
function wear({player, slot, beforeItemStack: before, itemStack: after}: PlayerInventoryItemChangeAfterEvent): AdvancementEvent["wear"] {
  if (!before || actions.get(player.id) !== system.currentTick || slot !== player.selectedSlotIndex) return;
  const old = before.getComponent("minecraft:durability");
  if (!old) return;
  if (!after) return old.maxDurability - old.damage <= 1 ? {durability: 0, delta: -1} : undefined;
  const damage = after.typeId === before.typeId ? after.getComponent("minecraft:durability")?.damage : undefined;
  return damage !== undefined && damage > old.damage ? {durability: old.maxDurability - damage, delta: old.damage - damage} : undefined;
}

const sameStack = (a?: ItemStack, b?: ItemStack) => a?.typeId === b?.typeId && a?.amount === b?.amount
  && a?.getComponent("minecraft:durability")?.damage === b?.getComponent("minecraft:durability")?.damage;

/**
 * Use the same command path as manual grants, including immediate reward context and score projection.
 * Throws when a reward exceeds a safety budget, so that the caller stops before a commit (#873).
 */
export function dispatchAdvancement(runtime: RuntimeSession, event: AdvancementEvent): void {
  const timeExpired = tickDeadline(Date.now());
  for (const {ir, context} of advancementGrants(runtime.state, event)) {
    const result = runtime.execute(ir, context, undefined, {timeExpired});
    if (result.status !== "executed" || !result.projection.ok || "status" in result.core) throw Error("advancement grant failed: " + JSON.stringify(result));
    throwOnBudget(ir.source, result.core);
  }
}
/** The attributed input boundary shared by real events and the server fixture. */
export function dispatchEntityInteraction(runtime: RuntimeSession, player: Player, target: Entity, stack?: ItemStack): void {
  if (target.typeId === "je2be:interaction") recordInteraction(target, player, "interaction");
  dispatchAdvancement(runtime, {trigger: "player_interacted_with_entity", player: entity(player), entity: entity(target),
    ...(stack && {item: item(stack)!})});
}

const using = new Map<string, TriggerItem>();
const ages = new Map<string, number>();
export function runAdvancementTick(runtime: RuntimeSession): void {
  const online = new Set<string>();
  for (const p of world.getPlayers()) {
    online.add(p.id);
    const player = entity(p);
    dispatchAdvancement(runtime, {trigger: "tick", player});
    const stack = using.get(p.id);
    if (stack) dispatchAdvancement(runtime, {trigger: "using_item", player, item: stack});
    const age = (ages.get(p.id) ?? 0) + 1;
    ages.set(p.id, age);
    if (age % 20 === 0) dispatchAdvancement(runtime, {trigger: "location", player});
  }
  for (const id of ages.keys()) if (!online.has(id)) { ages.delete(id); using.delete(id); }
}

export function registerAdvancementTriggers(session: () => RuntimeSession | undefined, startup: StartupQueue): void {
  const safe = (fn: (runtime: RuntimeSession) => void) => {
    const runtime = session();
    if (!runtime) return;
    try { fn(runtime); } catch (error) { runtime.halt(); console.warn("[je2be] advancement event stopped: " + error); }
  };
  const emit = (player: Player, build: () => AdvancementEvent) => {
    if (session()) return safe(r => dispatchAdvancement(r, build()));
    // Read the event now: its entities may be gone when the session starts (#857).
    try {
      const event = build();
      startup.defer(() => { if (player.isValid) safe(r => dispatchAdvancement(r, event)); });
    } catch (error) { console.warn("[je2be] advancement event during startup: " + error); }
  };
  world.afterEvents.itemStartUse.subscribe(e => { using.set(e.source.id, item(e.itemStack)!); });
  const stop = (e: {source: Player}) => { using.delete(e.source.id); };
  world.afterEvents.itemStopUse.subscribe(stop);
  world.afterEvents.itemReleaseUse.subscribe(stop);
  /** Java grants a fatal hit's kill before the hit itself; Bedrock reports the hit first (#1134). */
  const fatal = new Map<string, {source: EntityDamageSource; grant: () => void}>();
  const releaseHit = (id: string) => {
    const hit = fatal.get(id);
    fatal.delete(id);
    hit?.grant();
  };
  world.afterEvents.entityDie.subscribe(e => {
    using.delete(e.deadEntity.id);
    // Another cause, such as `kill`, ended an entity that this hit had left alive.
    const hit = fatal.get(e.deadEntity.id)?.source;
    if (hit && (hit.cause !== e.damageSource.cause || hit.damagingEntity?.id !== e.damageSource.damagingEntity?.id)) releaseHit(e.deadEntity.id);
    const player = creditedPlayer(e.deadEntity, attackerOf(e.damageSource));
    // Projectiles also die, and are gone by now.
    if (player && e.deadEntity.isValid && player.id !== e.deadEntity.id) emit(player, () => ({trigger: "player_killed_entity", player: entity(player), entity: entity(e.deadEntity), ...damage(e.damageSource)}));
    releaseHit(e.deadEntity.id);
  });
  world.afterEvents.itemCompleteUse.subscribe(e => {
    using.delete(e.source.id);
    // itemCompleteUse also fires for charging items such as crossbows.
    if (isConsumableItem(e.itemStack.typeId)) {
      emit(e.source, () => ({trigger: "consume_item", player: entity(e.source), item: item(e.itemStack)!}));
    }
  });
  const act = (player: Entity | undefined) => { if (player?.typeId === "minecraft:player") actions.set(player.id, system.currentTick); };
  world.afterEvents.entityHitEntity.subscribe(e => act(e.damagingEntity));
  world.afterEvents.playerBreakBlock.subscribe(e => act(e.player));
  world.afterEvents.itemUse.subscribe(e => act(e.source));
  world.afterEvents.itemReleaseUse.subscribe(e => act(e.source));
  // The totem is already gone in the after event. Bedrock uses the offhand first.
  const totems = new Map<string, TriggerItem>();
  world.beforeEvents.entityHeal.subscribe(({healedEntity, healSource}) => {
    if (healSource.cause !== EntityHealCause.TotemOfUndying || healedEntity.typeId !== "minecraft:player") return;
    const equipment = healedEntity.getComponent("minecraft:equippable");
    const totem = [EquipmentSlot.Offhand, EquipmentSlot.Mainhand].map(slot => equipment?.getEquipment(slot)).find(s => s?.typeId === "minecraft:totem_of_undying");
    if (totem) totems.set(healedEntity.id, item(totem)!);
  });
  world.afterEvents.entityHeal.subscribe(({healedEntity, healSource}) => {
    if (healSource.cause !== EntityHealCause.TotemOfUndying) return;
    const totem = totems.get(healedEntity.id);
    totems.delete(healedEntity.id);
    if (totem) emit(healedEntity as Player, () => ({trigger: "used_totem", player: entity(healedEntity), item: totem}));
  });
  world.afterEvents.playerInteractWithBlock.subscribe(({player, block, beforeItemStack, itemStack}) => {
    act(player);
    const usesItem = beforeItemStack && (player.isSneaking || !isUsableBlock(block.typeId) || !sameStack(beforeItemStack, itemStack));
    for (const trigger of [usesItem ? "item_used_on_block" : "default_block_use", "any_block_use"] as const) {
      emit(player, () => ({trigger, player: entity(player), block: [block.x + 0.5, block.y + 0.5, block.z + 0.5],
        // Java gives default_block_use no tool.
        ...(beforeItemStack && trigger !== "default_block_use" && {item: item(beforeItemStack)!})}));
    }
  });
  world.afterEvents.playerInteractWithEntity.subscribe(({player, target, beforeItemStack}) => {
    act(player);
    const interact = () => safe(r => dispatchEntityInteraction(r, player, target, beforeItemStack));
    if (session()) interact();
    else startup.defer(() => { if (player.isValid && target.isValid) interact(); });
  });
  world.beforeEvents.entityHurt.subscribe(({damageSource: {damagingProjectile: projectile}}) => {
    if (!projectile?.isValid) return;
    for (const [id, {tick}] of hits) if (tick < system.currentTick - 1) hits.delete(id);
    hits.set(projectile.id, {projectile: entity(projectile), owner: projectile.getComponent("minecraft:projectile")?.owner, tick: system.currentTick});
  });
  world.afterEvents.entityHurt.subscribe(e => {
    if (!e.hurtEntity.isValid) return;
    const {hurtEntity: victim, damageSource} = e, source = attackerOf(damageSource);
    // An earlier hit of the same tick was not the fatal one.
    releaseHit(victim.id);
    const grants: [Player, AdvancementEvent][] = [];
    if (source?.typeId === "minecraft:player") {
      creditHit(victim, source as Player);
      grants.push([source as Player, {trigger: "player_hurt_entity", player: entity(source), entity: entity(victim)}]);
    }
    if (victim.typeId === "minecraft:player") grants.push([victim as Player, {trigger: "entity_hurt_player", player: entity(victim), ...damage(damageSource)}]);
    if (!grants.length) return;
    const grant = () => { for (const [player, event] of grants) if (player.isValid) emit(player, () => event); };
    if ((victim.getComponent("minecraft:health")?.currentValue ?? 1) > 0) return grant();
    fatal.set(victim.id, {source: damageSource, grant});
    // Without a death event the hit is still granted before the next tick.
    system.run(() => releaseHit(victim.id));
  });
  world.afterEvents.playerLeave.subscribe(e => { using.delete(e.playerId); ages.delete(e.playerId); actions.delete(e.playerId); });
  // Rewind the batch from the live inventory, then replay all payloads. A live slot read alone loses
  // intermediate changes and first-event reads can already include later writes in the same tick (#411).
  let pending: PlayerInventoryItemChangeAfterEvent[] = [];
  world.afterEvents.playerInventoryItemChange.subscribe(e => {
    const worn = wear(e);
    if (worn) emit(e.player, () => ({trigger: "item_durability_changed", player: entity(e.player), item: item(e.beforeItemStack)!, wear: worn}));
    pending.push(e);
    if (pending.length !== 1) return;
    const flush = () => {
      const batch = pending; pending = [];
      safe(runtime => {
        const inventories = new Map<string, (TriggerItem | undefined)[]>();
        for (const e of batch) if (e.player.isValid && !inventories.has(e.player.id)) {
          const container = e.player.getComponent("minecraft:inventory")!.container;
          const equipment = e.player.getComponent("minecraft:equippable");
          inventories.set(e.player.id, [
            ...Array.from({length: container.size}, (_, i) => item(container.getItem(i))),
            ...[EquipmentSlot.Feet, EquipmentSlot.Legs, EquipmentSlot.Chest, EquipmentSlot.Head, EquipmentSlot.Offhand].map(slot => item(equipment?.getEquipment(slot))),
            // The Java 26.3 scenario measures 43 total slots with ordinary equipment empty.
            // The two slots beyond main inventory, armor and offhand have no projection here.
            undefined, undefined,
          ]);
        }
        // Both Hotbar and Inventory payloads use absolute container indices (slot 35 is measured).
        const slot = (e: PlayerInventoryItemChangeAfterEvent) => e.slot;
        for (const e of [...batch].reverse()) {
          const inv = inventories.get(e.player.id);
          if (inv) inv[slot(e)] = item(e.beforeItemStack);
        }
        for (const e of batch) {
          const inv = inventories.get(e.player.id);
          if (!inv || !e.player.isValid) continue;
          inv[slot(e)] = item(e.itemStack);
          dispatchAdvancement(runtime, {trigger: "inventory_changed", player: entity(e.player), inventory: inv,
            ...(e.itemStack && {item: item(e.itemStack)!})});
        }
      });
    };
    // While the runtime starts, the batch keeps growing: the live inventory is read only when it is replayed (#857).
    system.run(() => { if (session() || startup.defer(flush) !== undefined) flush(); });
  });
}
