import { recordInteraction } from "./interaction.ts";
import { system, world, EquipmentSlot, type Entity, type ItemStack, type Player, type PlayerInventoryItemChangeAfterEvent } from "@minecraft/server";
import { advancementGrants, type AdvancementEvent, type TriggerItem } from "../../core/src/features/advancement/triggers.ts";
import { javaEntityType } from "../../core/src/command/bedrock-command-ids.ts";
import { dimensionId, type RuntimeEntity } from "../../core/src/runtime/context.ts";
import type { RuntimeSession } from "./host.ts";

function entity(e: Entity): RuntimeEntity {
  const {x, y, z} = e.location, rotation = e.getRotation();
  return {id: e.id, ...(e.typeId === "minecraft:player" && {name: (e as Player).name}), type: javaEntityType(e.typeId),
    tags: e.getTags(), position: [x, y, z], rotation: [rotation.y, rotation.x], dimension: dimensionId(e.dimension.id), eyeHeight: 1.62};
}
const item = (s?: ItemStack): TriggerItem | undefined => s ? {id: s.typeId, count: s.amount, max: s.maxAmount} : undefined;

/** Use the same command path as manual grants, including immediate reward context and score projection. */
export function dispatchAdvancement(runtime: RuntimeSession, event: AdvancementEvent): void {
  for (const {ir, context} of advancementGrants(runtime.state, event)) {
    const result = runtime.execute(ir, context);
    if (result.status !== "executed" || !result.projection.ok || "status" in result.core) throw Error("advancement grant failed: " + JSON.stringify(result));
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

export function registerAdvancementTriggers(session: () => RuntimeSession | undefined): void {
  const safe = (fn: (runtime: RuntimeSession) => void) => {
    const runtime = session();
    if (!runtime) return;
    try { fn(runtime); } catch (error) { runtime.halt(); console.warn("[je2be] advancement event stopped: " + error); }
  };
  world.afterEvents.itemStartUse.subscribe(e => { using.set(e.source.id, item(e.itemStack)!); });
  const stop = (e: {source: Player}) => { using.delete(e.source.id); };
  world.afterEvents.itemStopUse.subscribe(stop);
  world.afterEvents.itemReleaseUse.subscribe(stop);
  world.afterEvents.entityDie.subscribe(e => { using.delete(e.deadEntity.id); });
  world.afterEvents.itemCompleteUse.subscribe(e => {
    using.delete(e.source.id);
    if (e.itemStack.typeId === "minecraft:apple") safe(r => dispatchAdvancement(r, {trigger: "consume_item", player: entity(e.source), item: item(e.itemStack)!}));
  });
  world.afterEvents.playerInteractWithEntity.subscribe(e => safe(r => dispatchEntityInteraction(r, e.player, e.target, e.beforeItemStack)));
  world.afterEvents.entityHurt.subscribe(e => {
    const source = e.damageSource.damagingEntity;
    if (source?.typeId === "minecraft:player") safe(r => dispatchAdvancement(r, {trigger: "player_hurt_entity", player: entity(source), entity: entity(e.hurtEntity)}));
  });
  world.afterEvents.playerLeave.subscribe(e => { using.delete(e.playerId); ages.delete(e.playerId); });
  // Rewind the batch from the live inventory, then replay all payloads. A live slot read alone loses
  // intermediate changes and first-event reads can already include later writes in the same tick (#411).
  let pending: PlayerInventoryItemChangeAfterEvent[] = [];
  world.afterEvents.playerInventoryItemChange.subscribe(e => {
    pending.push(e);
    if (pending.length !== 1) return;
    system.run(() => {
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
    });
  });
}
