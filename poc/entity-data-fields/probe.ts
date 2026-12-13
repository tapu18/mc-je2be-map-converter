// #892: entity state behind the Java NBT fields Health, Invulnerable, Owner and PickupDelay.
import { EntityDamageCause, GameMode, ItemStack, system, world, type Entity } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const dim = () => world.getDimension("overworld");
const out = (kind: string, row: object) => console.log(`FIELD_ROW ${JSON.stringify({ kind, ...row })}`);
const attempt = (f: () => unknown) => { try { return f() ?? null; } catch (error) { return `error: ${error}`; } };
const wait = (ticks: number) => new Promise<void>(resolve => system.runTimeout(resolve, ticks));
const spawn = (type: string, x: number, y = -60) => dim().spawnEntity(type as "minecraft:pig", { x: x + 0.5, y, z: 20.5 });
const health = (entity: Entity) => entity.isValid ? entity.getComponent("minecraft:health")?.currentValue ?? null : "removed";

const immune = new Set<string>();
const hurts = new Map<string, string[]>();
world.beforeEvents.entityHurt.subscribe(event => {
  hurts.set(event.hurtEntity.id, [...hurts.get(event.hurtEntity.id) ?? [], `${event.damageSource.cause}:${event.damage}`]);
  if (immune.has(event.hurtEntity.id)) event.cancel = true;
});
let blocked: string | undefined;
let attempts: number[] = [];
world.beforeEvents.entityItemPickup.subscribe(event => {
  if (event.entity.typeId !== "minecraft:player") return;
  attempts.push(system.currentTick);
  if (event.item.id === blocked) event.cancel = true;
});

async function run() {
  const player = spawnSimulatedPlayer({ x: 8.5, y: -59, z: 8.5, dimension: dim() }, "Probe", GameMode.Survival);
  await wait(20);
  // ---- Health ----
  for (const [i, type] of ["zombie", "villager_v2", "wolf", "iron_golem", "armor_stand", "minecart", "arrow", "ender_crystal"].entries()) {
    const entity = spawn(`minecraft:${type}`, i);
    const h = entity.getComponent("minecraft:health");
    const row: Record<string, unknown> = { type, has: !!h };
    if (h) {
      Object.assign(row, { current: h.currentValue, min: h.effectiveMin, max: h.effectiveMax, default: h.defaultValue });
      for (const value of [7.3, 0.5, h.effectiveMax + 10, -1]) row[`set ${value > h.effectiveMax ? "max+10" : value}`] = [attempt(() => h.setCurrentValue(value)), attempt(() => health(entity))];
      attempt(() => h.setCurrentValue(Math.min(7.3, h.effectiveMax)));
      await wait(1);
      row["7.3 next tick"] = health(entity);
      row.zero = attempt(() => h.setCurrentValue(0));
      row.after = [] as unknown[];
      for (const ticks of [0, 1, 1, 8, 10, 20]) { await wait(ticks || 1); (row.after as unknown[]).push(health(entity)); }
    }
    out("health", row);
    if (entity.isValid) entity.remove();
  }
  const ph = player.getComponent("minecraft:health")!;
  out("player health", { current: ph.currentValue, max: ph.effectiveMax, set: attempt(() => ph.setCurrentValue(7.5)), read: ph.currentValue });
  ph.resetToMaxValue();
  // ---- Pickup delay ----
  player.teleport({ x: 20.5, y: -60, z: 8.5 });
  await wait(20);
  for (const hold of [0, 60]) {
    attempts = [];
    const start = system.currentTick;
    const item = dim().spawnItem(new ItemStack("minecraft:stick", 1), { x: 20.5, y: -59.5, z: 8.5 });
    item.clearVelocity();
    blocked = hold ? item.id : undefined;
    if (hold) system.runTimeout(() => { blocked = undefined; }, hold);
    while (item.isValid && system.currentTick < start + 200) await wait(1);
    out("pickup", { hold, gone: !item.isValid, ticks: system.currentTick - start, first: attempts[0] === undefined ? null : attempts[0] - start, attempts: attempts.length });
    if (item.isValid) item.remove();
  }
  // Items a player throws have a native delay that no script API exposes.
  attempts = [];
  player.setItem(new ItemStack("minecraft:stick", 1), 0, true);
  await wait(2);
  const dropped = system.currentTick;
  const drop = attempt(() => player.dropSelectedItem());
  const thrown = dim().getEntities({ type: "minecraft:item", location: player.location, maxDistance: 4 })[0];
  for (let i = 0; i < 60 && thrown?.isValid; i++) { if (i < 5) thrown.teleport(player.location); await wait(1); }
  out("player drop", { drop, found: !!thrown, gone: !thrown?.isValid, first: attempts[0] === undefined ? null : attempts[0] - dropped });
  // ---- Invulnerable ----
  for (const [i, type] of ["zombie", "cow", "armor_stand", "minecart", "chest_minecart", "boat", "ender_crystal"].entries()) {
    for (const guard of [false, true]) for (const action of ["damage", "void", "override", "attack", "fire", "explosion", "kill"]) {
      const entity = spawn(`minecraft:${type}`, i);
      if (guard) immune.add(entity.id);
      await wait(1);
      const before = health(entity);
      const result = attempt(() => {
        switch (action) {
          case "damage": return entity.applyDamage(3, { cause: EntityDamageCause.entityAttack });
          case "void": return entity.applyDamage(3, { cause: EntityDamageCause.void });
          case "override": return entity.applyDamage(3, { cause: EntityDamageCause.override });
          case "attack": player.teleport({ x: i + 0.5, y: -60, z: 18.5 }); return player.attackEntity(entity);
          case "fire": return entity.setOnFire(3, true);
          case "explosion": return dim().createExplosion({ x: i + 0.5, y: -60, z: 22 }, 2, { breaksBlocks: false });
          case "kill": return entity.kill();
        }
      });
      await wait(action === "fire" ? 50 : 3);
      out("hurt", { type, guard, action, result, before, after: health(entity), events: [...new Set((hurts.get(entity.isValid ? entity.id : "") ?? []).map(e => e.split(":")[0]))] });
      if (entity.isValid) entity.remove();
      for (const item of dim().getEntities({ type: "minecraft:item", location: { x: i + 0.5, y: -60, z: 20.5 }, maxDistance: 6 })) item.remove();
    }
  }
  // ---- Owner of projectiles ----
  const pig = spawn("minecraft:pig", 12);
  for (const type of ["arrow", "thrown_trident", "snowball", "small_fireball", "shulker_bullet", "fireworks_rocket", "wolf"]) {
    const entity = attempt(() => spawn(`minecraft:${type}`, 10, -50)) as Entity | string;
    if (typeof entity === "string") { out("owner", { type, error: entity }); continue; }
    const projectile = entity.getComponent("minecraft:projectile");
    out("owner", {
      type, has: !!projectile, initial: attempt(() => projectile?.owner?.typeId),
      mob: attempt(() => { projectile!.owner = pig; return projectile!.owner?.typeId; }),
      player: attempt(() => { projectile!.owner = player; return entity.getComponent("minecraft:projectile")!.owner?.typeId; }),
      self: attempt(() => { projectile!.owner = entity; return projectile!.owner?.typeId; }),
      clear: attempt(() => { delete projectile!.owner; projectile!.owner = undefined as unknown as Entity; return projectile!.owner?.typeId; }),
    });
    entity.remove();
  }
  pig.remove();
  // ---- Owner of tamed mobs ----
  for (const type of ["wolf", "cat", "parrot", "horse", "zombie"]) {
    const entity = spawn(`minecraft:${type}`, 12);
    const state = () => ({
      tameable: attempt(() => { const c = entity.getComponent("minecraft:tameable"); return c ? [c.isTamed, c.tamedToPlayerId === player.id] : null; }),
      mount: attempt(() => { const c = entity.getComponent("minecraft:tamemount"); return c ? [c.isTamed, c.tamedToPlayerId === player.id] : null; }),
      tamed: attempt(() => { const c = entity.getComponent("minecraft:is_tamed"); return c ? [c.tamedToPlayerId === player.id] : null; }),
    });
    const before = state();
    const event = attempt(() => { entity.triggerEvent("minecraft:on_tame"); return true; });
    await wait(1);
    const withoutOwner = state();
    entity.remove();
    const second = spawn(`minecraft:${type}`, 12);
    const tame = attempt(() => (second.getComponent("minecraft:tameable") ?? second.getComponent("minecraft:tamemount") as any)?.tame(player));
    const tamedState = () => ({ tameable: attempt(() => second.getComponent("minecraft:tameable")?.tamedToPlayerId === player.id), tamed: attempt(() => second.getComponent("minecraft:is_tamed")?.tamedToPlayerId === player.id), collar: !!second.getComponent("minecraft:is_tamed") });
    const immediate = tamedState();
    await wait(2);
    out("tame", { type, before, event, withoutOwner, tame, immediate, later: second.isValid ? tamedState() : null });
    second.remove();
  }
  // ---- Baby mobs (Age) ----
  for (const type of ["villager_v2", "cow", "wolf"]) {
    const entity = spawn(`minecraft:${type}`, 14);
    const event = attempt(() => { entity.triggerEvent("minecraft:entity_born"); return true; });
    await wait(1);
    out("baby", { type, event, baby: !!entity.getComponent("minecraft:is_baby"), ageable: attempt(() => entity.getComponent("minecraft:ageable")?.duration) });
    entity.remove();
  }
  console.log("FIELD_DONE");
}

system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id !== "probe:fields") return;
  if (message === "despawn") {
    const start = system.currentTick;
    const item = dim().spawnItem(new ItemStack("minecraft:stick", 1), { x: 28.5, y: -59.5, z: 28.5 });
    const timer = system.runInterval(() => {
      if (item.isValid) return;
      system.clearRun(timer);
      out("despawn", { ticks: system.currentTick - start });
      console.log("FIELD_DESPAWN_DONE");
    }, 1);
    return;
  }
  run().catch(error => console.log(`FIELD_ERROR ${error}`));
});
