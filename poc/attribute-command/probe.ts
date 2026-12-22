// #961: what the stable Script API can change of the state behind Java's attributes.
import { EntityDamageCause, EquipmentSlot, GameMode, InputPermissionCategory, ItemStack, system, world, type Entity, type Player } from "@minecraft/server";
import { spawnSimulatedPlayer, type SimulatedPlayer } from "@minecraft/server-gametest";

const row = (kind: string, data: object) => console.warn("ATTR_ROW " + JSON.stringify({kind, ...data}));
const wait = (n: number) => system.waitTicks(n);
const attempt = (run: () => unknown) => { try { const value = run(); return value === undefined ? true : value; } catch (error) { return String(error).split("\n")[0]; } };
const round = (n: number) => Math.round(n * 1000) / 1000;
const overworld = () => world.getDimension("overworld");
const spawn = (type: string, x: number, z: number) => overworld().spawnEntity(`minecraft:${type}` as never, {x, y: -60, z});
const INFINITE = 20_000_000;

let hurt: object[] = [];
let change: ((damage: number, victim: Entity) => number | undefined) | undefined;
world.beforeEvents.entityHurt.subscribe(event => {
  hurt.push({cause: event.damageSource.cause, damage: round(event.damage), by: event.damageSource.damagingEntity?.typeId, victim: event.hurtEntity.typeId});
  const next = change?.(event.damage, event.hurtEntity);
  if (next !== undefined) event.damage = next;
});

async function movement(player: SimulatedPlayer) {
  for (const type of ["cow", "zombie", "villager_v2", "horse", "iron_golem", "bee", "squid", "armor_stand"]) {
    const entity = spawn(type, 4.5, 4.5);
    await wait(2);
    const read = () => { const c = entity.getComponent("minecraft:movement"); return c && {current: round(c.currentValue), default: round(c.defaultValue), max: c.effectiveMax, min: c.effectiveMin}; };
    const component = entity.getComponent("minecraft:movement");
    const result: Record<string, unknown> = {type, initial: read()};
    if (component) {
      result.set0 = attempt(() => component.setCurrentValue(0)); result.after0 = read();
      result.set2 = attempt(() => component.setCurrentValue(2)); await wait(20); result.after2 = read();
      entity.addEffect("speed", 100, {amplifier: 1}); await wait(2); result.speed = read();
      entity.removeEffect("speed"); await wait(2); result.cleared = read();
    }
    row("movement", result);
    entity.remove();
  }
  const component = player.getComponent("minecraft:movement")!;
  const read = () => round(component.currentValue);
  const walk = async () => {
    player.teleport({x: 8.5, y: -60, z: 2.5}, {rotation: {x: 0, y: 0}}); await wait(5);
    player.moveRelative(0, 1); await wait(20);
    const from = player.location.z; await wait(20);
    const moved = round(player.location.z - from);
    player.stopMoving(); await wait(5);
    return moved;
  };
  const result: Record<string, unknown> = {type: "player", default: component.defaultValue, initial: read(), max: component.effectiveMax, walk: await walk()};
  result.set = attempt(() => component.setCurrentValue(0.05)); result.half = [read(), await walk(), read()];
  component.setCurrentValue(0); result.zero = [read(), await walk(), read()];
  component.setCurrentValue(0.2); result.double = [read(), await walk(), read()];
  player.addEffect("speed", 200, {amplifier: 1}); await wait(2); result.speed = read(); player.removeEffect("speed"); await wait(2); result.cleared = read();
  player.addEffect("speed", 200, {amplifier: 1}); await wait(2); component.setCurrentValue(0.3); result.setDuringEffect = read(); await wait(2); player.removeEffect("speed"); await wait(2); result.afterEffect = read();
  component.setCurrentValue(0.2);
  player.isSprinting = true; await wait(2); result.sprint = read(); player.isSprinting = false; await wait(2); result.walkAgain = read();
  component.resetToDefaultValue(); result.reset = read();
  row("movement", result);
}

async function health(player: Player) {
  for (const entity of [player, spawn("cow", 4.5, 4.5), spawn("zombie", 6.5, 4.5), spawn("iron_golem", 9.5, 4.5), spawn("horse", 12.5, 4.5), spawn("wither_skeleton", 14.5, 4.5), spawn("armor_stand", 3.5, 8.5)]) {
    await wait(2);
    const component = entity.getComponent("minecraft:health")!;
    const read = () => [component.effectiveMax, round(component.currentValue)];
    const result: Record<string, unknown> = {type: entity.typeId, initial: read()};
    for (const amplifier of [0, 4, 100, 255]) {
      attempt(() => entity.removeEffect("health_boost"));
      const added = attempt(() => { entity.addEffect("health_boost", INFINITE, {amplifier, showParticles: false}); });
      const now = read(); await wait(2);
      result[`boost ${amplifier}`] = {added, now, later: read()};
    }
    result.set = [attempt(() => component.setCurrentValue(500.5)), read()];
    result.weaker = [attempt(() => { entity.addEffect("health_boost", INFINITE, {amplifier: 1}); }), read()];
    result.removed = [attempt(() => entity.removeEffect("health_boost")), read()]; await wait(2);
    result.later = read();
    row("health", result);
    if (entity !== player) entity.remove();
  }
}

async function damage(player: SimulatedPlayer) {
  const equip = (slot: EquipmentSlot, id?: string) => player.getComponent("minecraft:equippable")!.setEquipment(slot, id ? new ItemStack(id) : undefined);
  const hit = async (name: string, armor = false) => {
    const zombie = spawn("cow", 8.5, 10.5);
    const target = armor ? spawn("zombie", 8.5, 10.5) : zombie;
    if (armor) { zombie.remove(); for (const [slot, id] of [["head", "diamond_helmet"], ["chest", "diamond_chestplate"], ["legs", "diamond_leggings"], ["feet", "diamond_boots"]]) overworld().runCommand(`replaceitem entity @e[type=zombie] slot.armor.${slot} 0 ${id}`); }
    player.teleport({x: 8.5, y: -60, z: 9}, {rotation: {x: 0, y: 0}}); target.addEffect("slowness", 200, {amplifier: 100});
    await wait(12);
    hurt = [];
    const component = target.getComponent("minecraft:health")!; component.setCurrentValue(component.effectiveMax);
    const before = component.currentValue;
    player.attackEntity(target); await wait(3);
    row("attack", {name, events: hurt, lost: round(before - (attempt(() => component.currentValue) as number))});
    if (target.isValid) target.remove();
    await wait(2);
  };
  await hit("hand");
  equip(EquipmentSlot.Mainhand, "minecraft:diamond_sword"); await hit("diamond_sword"); await hit("diamond_sword armor", true);
  equip(EquipmentSlot.Mainhand);
  change = () => 5; await hit("hand set to 5"); await hit("hand set to 5 armor", true);
  change = () => 0; await hit("hand set to 0"); change = undefined;
  // Damage a player takes, with and without armor.
  const take = async (name: string, amount: number, cause: EntityDamageCause) => {
    await wait(12); hurt = [];
    const component = player.getComponent("minecraft:health")!; component.resetToMaxValue();
    const before = component.currentValue; player.applyDamage(amount, {cause}); await wait(2);
    row("take", {name, events: hurt, lost: round(before - component.currentValue)});
  };
  const armor = () => { const c = player.getComponent("minecraft:equippable")!; return [c.totalArmor, c.totalToughness]; };
  await take("bare", 10, EntityDamageCause.entityAttack);
  for (const [slot, id] of [[EquipmentSlot.Head, "diamond_helmet"], [EquipmentSlot.Chest, "diamond_chestplate"], [EquipmentSlot.Legs, "diamond_leggings"], [EquipmentSlot.Feet, "diamond_boots"]] as const) equip(slot, `minecraft:${id}`);
  row("armor", {player: armor()});
  await take("diamond", 10, EntityDamageCause.entityAttack); await take("diamond fall", 10, EntityDamageCause.fall); await take("diamond magic", 10, EntityDamageCause.magic);
  for (const slot of [EquipmentSlot.Head, EquipmentSlot.Chest, EquipmentSlot.Legs, EquipmentSlot.Feet]) equip(slot);
  row("armor", {player: armor()});
  for (const height of [2, 3.5, 5, 10.5]) {
    player.getComponent("minecraft:health")!.resetToMaxValue(); await wait(12); hurt = [];
    player.teleport({x: 8.5, y: -60 + height, z: 8.5}); await wait(40);
    row("fall", {height, events: hurt, health: round(player.getComponent("minecraft:health")!.currentValue)});
  }
}

async function jump(player: SimulatedPlayer) {
  const top = async () => { const from = player.location.y; let high = from; player.jump(); for (let i = 0; i < 12; i++) { await wait(1); high = Math.max(high, player.location.y); } await wait(5); return round(high - from); };
  const result: Record<string, unknown> = {normal: await top()};
  player.inputPermissions.setPermissionCategory(InputPermissionCategory.Jump, false); await wait(2);
  result.disabled = await top();
  player.inputPermissions.setPermissionCategory(InputPermissionCategory.Jump, true); await wait(2);
  result.enabled = await top();
  row("jump", result);
}

system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:attribute") return;
  try {
    for (const command of ["gamerule domobspawning false", "gamerule domobloot false", "gamerule naturalregeneration false", "time set midnight"]) overworld().runCommand(command);
    const player = spawnSimulatedPlayer({x: 8.5, y: -60, z: 8.5, dimension: overworld()}, "Probe", GameMode.Survival);
    await wait(20);
    await movement(player); await health(player); await damage(player); await jump(player);
    console.warn("ATTR_DONE");
  } catch (error) { console.warn("ATTR_ERROR " + error + (error as Error).stack); }
});
