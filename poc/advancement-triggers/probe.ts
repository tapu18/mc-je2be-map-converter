import { EquipmentSlot, GameMode, ItemStack, PlayerInventoryType, system, world, type Entity, type Player } from "@minecraft/server";
import { LookDuration, spawnSimulatedPlayer } from "@minecraft/server-gametest";

const dimension = () => world.getDimension("overworld");
const origin = { x: 8.5, y: 80, z: 8.5 };
const station = { ...origin, x: 12.5 };
const stack = (item?: ItemStack) => item ? [item.typeId, item.amount] : null;
const slot = (source: Player, index: number) => source.getComponent("minecraft:inventory")!.container.getItem(index);
const durability = (item?: ItemStack) => item?.getComponent("minecraft:durability")?.damage ?? null;

let player: Player | undefined;
type Observation = [tick: number, event: string, ...details: unknown[]];
let trace: Observation[] = [];
let start = 0;
let active = false;
const targetTag = "advancement-probe";

function append(name: string, ...details: unknown[]) {
  if (active) trace.push([system.currentTick - start, name, ...details]);
}

function record(name: string, source: { id: string } | undefined, ...details: unknown[]) {
  if (source && source.id === player?.id) append(name, ...details);
}

const events = world.afterEvents;
events.playerInventoryItemChange.subscribe(e => record(
  "inventory", e.player, e.inventoryType, e.slot, stack(e.beforeItemStack), stack(e.itemStack),
  e.inventoryType === PlayerInventoryType.Hotbar ? stack(slot(e.player, e.slot)) : null,
  durability(e.beforeItemStack), durability(e.itemStack),
));
events.itemStartUse.subscribe(e => record("start", e.source, stack(e.itemStack), e.useDuration));
events.itemStopUse.subscribe(e => record("stop", e.source, stack(e.itemStack), e.useDuration));
events.itemReleaseUse.subscribe(e => record("release", e.source, stack(e.itemStack), e.useDuration));
events.itemCompleteUse.subscribe(e => record("complete", e.source, stack(e.itemStack), e.useDuration, stack(slot(e.source, e.source.selectedSlotIndex))));
events.itemUse.subscribe(e => record("use", e.source, stack(e.itemStack)));
world.beforeEvents.playerInteractWithEntity.subscribe(e => record("interact-before", e.player, e.target.typeId, stack(e.itemStack)));
events.playerInteractWithEntity.subscribe(e => record("interact-after", e.player, e.target.typeId, stack(e.beforeItemStack), stack(e.itemStack)));
events.entityHitEntity.subscribe(e => record("hit", e.damagingEntity, e.hitEntity.typeId));
events.dataDrivenEntityTrigger.subscribe(e => {
  if (e.eventId === "probe:clicked") append("custom-click", e.entity.typeId);
});
function hurt(name: string, target: Entity, source: Entity | undefined, cause: string, damage: number, projectile?: Entity) {
  if (target.hasTag(targetTag)) append(name, target.typeId, cause, damage, source?.id === player?.id, projectile?.typeId ?? null);
}
world.beforeEvents.entityHurt.subscribe(e => {
  hurt("hurt-before", e.hurtEntity, e.damageSource.damagingEntity, e.damageSource.cause, e.damage, e.damageSource.damagingProjectile);
  if (e.hurtEntity.typeId === "probe:interaction" && e.hurtEntity.hasTag(targetTag)) e.cancel = true;
});
events.entityHurt.subscribe(e => hurt("hurt-after", e.hurtEntity, e.damageSource.damagingEntity, e.damageSource.cause, e.damage, e.damageSource.damagingProjectile));

system.runInterval(() => {
  if (!active || !player) return;
  const { x, y, z } = player.location;
  const block = player.dimension.getBlock({ x, y: y - 1, z });
  record("sample", player, x >= 12 && x < 13, player.dimension.id, block?.typeId, player.dimension.getBiome({ x, y, z }).id,
    stack(player.getComponent("minecraft:equippable")?.getEquipment(EquipmentSlot.Mainhand)));
});

async function probe() {
  const dim = dimension();
  dim.runCommand("fill 5 79 5 16 79 16 stone");
  dim.runCommand("setblock 12 79 8 emerald_block");
  const bot = spawnSimulatedPlayer({ ...origin, dimension: dim }, "TriggerProbe", GameMode.Survival);
  const inventory = bot.getComponent("minecraft:inventory")!.container;
  player = bot;
  const results: Record<string, { sampleTicks: number[]; trace: Observation[] }> = {};
  async function trial(name: string, action: () => void | boolean | Promise<void>, ticks = 4) {
    trace = [];
    start = system.currentTick;
    active = true;
    record("action", bot);
    const accepted = await action();
    if (typeof accepted === "boolean") record("accepted", bot, accepted);
    await system.waitTicks(ticks);
    active = false;
    const eventTicks = new Set(trace.filter(([, event]) => event !== "sample").map(([tick]) => tick));
    results[name] = {
      sampleTicks: trace.filter(([, event]) => event === "sample").map(([tick]) => tick),
      trace: trace.filter(([tick, event]) => event !== "sample" || eventTicks.has(tick) || eventTicks.has(tick - 1)),
    };
  }
  try {
    await system.waitTicks(4);
    await trial("idle", () => {});
    await trial("inventory", () => inventory.setItem(3, new ItemStack("minecraft:emerald", 2)));
    await trial("pulse", () => {
      inventory.setItem(3, new ItemStack("minecraft:diamond"));
      inventory.setItem(3, new ItemStack("minecraft:emerald", 2));
    });
    await trial("locationPulse", () => {
      bot.teleport(station);
      bot.teleport(origin);
    });
    await trial("location", () => bot.teleport(station));
    bot.teleport(origin);
    inventory.setItem(0, new ItemStack("minecraft:stick"));
    await system.waitTicks(2);
    await trial("stick", () => bot.useItemInSlot(0));
    inventory.setItem(0, new ItemStack("minecraft:bow"));
    inventory.setItem(1, new ItemStack("minecraft:arrow", 8));
    await system.waitTicks(2);
    bot.lookAtLocation({ ...origin, y: origin.y + 10 }, LookDuration.Continuous);
    await trial("bow", async () => {
      record("accepted", bot, bot.useItemInSlot(0));
      await system.waitTicks(6);
      record("stop-action", bot);
      bot.stopUsingItem();
    });
    bot.addEffect("hunger", 60, { amplifier: 255 });
    await system.waitTicks(40);
    inventory.setItem(0, new ItemStack("minecraft:apple", 2));
    await system.waitTicks(2);
    await trial("foodAbort", async () => {
      record("accepted", bot, bot.useItemInSlot(0));
      await system.waitTicks(6);
      record("stop-action", bot);
      bot.stopUsingItem();
    });
    await trial("food", () => bot.useItemInSlot(0), 40);

    // Without a spawn event some cows spawn as babies, and the arrow at y + 0.8 flies over them (#622).
    const cowSpot = { ...origin, z: 10.5 };
    const cow = dim.spawnEntity("minecraft:cow", cowSpot, { spawnEvent: "minecraft:spawn_adult" });
    const custom = dim.spawnEntity<string>("probe:interaction", { ...origin, x: 10.5 });
    cow.addTag(targetTag);
    custom.addTag(targetTag);
    try {
      inventory.setItem(0, new ItemStack("minecraft:wheat", 2));
      await system.waitTicks(2);
      await trial("interactCow", () => bot.interactWithEntity(cow));
      await trial("interactCustom", () => bot.interactWithEntity(custom));
      inventory.setItem(0, new ItemStack("minecraft:wooden_sword"));
      await system.waitTicks(2);
      await trial("attackCow", () => bot.attackEntity(cow));
      bot.lookAtLocation({ ...origin, x: 10.5, y: 80.3 }, LookDuration.Continuous);
      await system.waitTicks(12);
      await trial("attackCustom", () => bot.attack());
      await trial("scriptDamage", () => cow.applyDamage(1));
      await system.waitTicks(12);
      // A real projectile collision with an assigned owner, independent of simulated bow input.
      // The cow still panics from the attacks and may have walked off the platform, so bring it back first (#622).
      await trial("projectile", () => {
        cow.teleport(cowSpot);
        const { x, y, z } = cow.location;
        const arrow = dim.spawnEntity("minecraft:arrow", { x, y: y + 0.8, z: z - 2 });
        const projectile = arrow.getComponent("minecraft:projectile")!;
        projectile.owner = bot;
        projectile.shoot({ x: 0, y: 0, z: 2 });
      }, 8);
    } finally {
      if (cow.isValid) cow.remove();
      if (custom.isValid) custom.remove();
    }
    return results;
  } finally {
    active = false;
    player = undefined;
    bot.disconnect();
  }
}

system.afterEvents.scriptEventReceive.subscribe(async ({ id }) => {
  if (id !== "probe:advancements") return;
  try {
    for (const [trial, result] of Object.entries(await probe())) {
      console.log("ADVANCEMENT_PROBE " + JSON.stringify({ trial, ...result }));
    }
    console.log("ADVANCEMENT_PROBE_DONE");
  } catch (error) {
    console.log("ADVANCEMENT_PROBE_DONE " + String(error));
  }
});
