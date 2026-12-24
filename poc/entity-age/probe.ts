// #970: how long dropped items live, what respawning one keeps, and how mobs switch between baby and adult.
import { GameMode, ItemStack, system, world, type Entity, type Vector3 } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const dim = () => world.getDimension("overworld");
const out = (kind: string, row: object) => console.log(`AGE_ROW ${JSON.stringify({ kind, ...row })}`);
const attempt = (f: () => unknown) => { try { return f() ?? null; } catch (error) { return `error: ${error}`; } };
const wait = (ticks: number) => new Promise<void>(resolve => system.runTimeout(resolve, ticks));
const ITEM = "minecraft:item";
const saved = "probe:saved";

// ---- Events ----
const spawned = new Map<string, { tick: number; cause: string }>();
const loaded = new Map<string, number>();
const removed = new Map<string, { tick: number; before?: unknown }>();
world.afterEvents.entitySpawn.subscribe(({ entity, cause }) => { if (entity.isValid && entity.typeId === ITEM) spawned.set(entity.id, { tick: system.currentTick, cause }); });
world.afterEvents.entityLoad.subscribe(({ entity }) => {
  if (!entity.isValid || entity.typeId !== ITEM) return;
  loaded.set(entity.id, system.currentTick);
  out("load", { tick: system.currentTick, saved: entity.getDynamicProperty(saved) ?? null, tags: entity.getTags() });
});
world.beforeEvents.entityRemove.subscribe(({ removedEntity: entity }) => {
  if (entity.typeId !== ITEM) return;
  const before = attempt(() => { entity.setDynamicProperty(saved, `remove ${system.currentTick}`); return entity.getDynamicProperty(saved); });
  removed.set(entity.id, { tick: system.currentTick, before });
});
const grown: { id: string; event: string; tick: number }[] = [];
world.afterEvents.dataDrivenEntityTrigger.subscribe(({ entity, eventId }) => { grown.push({ id: entity.id, event: eventId, tick: system.currentTick }); });

const drop = (type: string, location: Vector3, count = 1) => { const item = dim().spawnItem(new ItemStack(type, count), location); item.clearVelocity(); return item; };
const baby = (entity: Entity) => !!entity.getComponent("minecraft:is_baby");

/** Java mobs that save `Age` (java-types.json), with the Bedrock name where it differs. */
const ageable = "armadillo axolotl bee camel cat chicken cow dolphin donkey fox glow_squid goat happy_ghast hoglin horse llama mooshroom mule nautilus ocelot panda pig polar_bear rabbit sheep skeleton_horse sniffer squid strider sulfur_cube trader_llama turtle villager_v2 wandering_trader wolf zombie_horse".split(" ");

async function mobs() {
  for (const type of ageable) {
    const entity = attempt(() => dim().spawnEntity(`minecraft:${type}` as "minecraft:pig", { x: 14.5, y: -60, z: 20.5 })) as Entity | string;
    if (typeof entity === "string") { out("mob", { type, error: entity }); continue; }
    const row: Record<string, unknown> = { type, spawnedBaby: baby(entity) };
    // Whatever else the events change: the appearance, the health and the tame state.
    const traits = () => Object.fromEntries(["variant", "mark_variant", "skin_id", "color", "health", "is_tamed", "tameable"].flatMap(name => {
      const component = entity.getComponent(`minecraft:${name}`) as { value?: unknown; currentValue?: unknown } | undefined;
      return component ? [[name, component.value ?? component.currentValue ?? true]] : [];
    }));
    const step = async (names: string | readonly string[]) => {
      const error = attempt(() => { for (const name of [names].flat()) entity.triggerEvent(name); return true; });
      const now = entity.isValid && baby(entity);
      await wait(1);
      return { error: error === true ? undefined : error, now, next: entity.isValid ? baby(entity) : "removed", duration: entity.isValid ? attempt(() => entity.getComponent("minecraft:ageable")?.duration) : null, growUp: entity.isValid ? attempt(() => entity.getComponent("minecraft:ageable")?.growUp.eventName) : null };
    };
    if (baby(entity)) await step(String(entity.getComponent("minecraft:ageable")?.growUp.eventName ?? "minecraft:ageable_grow_up"));
    const adult = JSON.stringify(traits());
    row.born = await step("minecraft:entity_born");
    const small = JSON.stringify(traits());
    const up = (row.born as { growUp?: string }).growUp ?? "minecraft:ageable_grow_up";
    row.grow = await step(up);
    const regrown = JSON.stringify(traits());
    row.traits = adult === small && small === regrown ? "kept" : [adult, small, regrown];
    // Both events in one tick.
    row.bornThenGrow = await step(["minecraft:entity_born", up]);
    row.born2 = await step("minecraft:entity_born");
    row.growThenBorn = await step([up, "minecraft:entity_born"]);
    if (entity.isValid) entity.remove();
    out("mob", row);
  }
}

async function respawn() {
  // #1332: while a player is in the world, the chunks around the world spawn keep their entities, though isChunkLoaded is
  // false. Each new world has a random spawn, which was sometimes near the chunk that unload() needs to leave.
  world.setDefaultSpawnLocation({ x: 8, y: -60, z: 8 });
  const player = spawnSimulatedPlayer({ x: 8.5, y: -59, z: 8.5, dimension: dim() }, "Probe", GameMode.Survival);
  await wait(20);
  world.scoreboard.addObjective("probe", "probe");
  for (const moving of [false, true]) {
    const item = drop("minecraft:stick", { x: 20.5, y: -50, z: 8.5 }, 7);
    item.addTag("probe_tag");
    item.nameTag = "Named";
    item.setDynamicProperty("probe:value", 5);
    world.scoreboard.getObjective("probe")!.setScore(item, 42);
    if (moving) item.applyImpulse({ x: 0.1, y: 0.2, z: 0 });
    await wait(3);
    const before = { location: item.location, velocity: item.getVelocity(), rotation: item.getRotation() };
    const copy = dim().spawnItem(item.getComponent("minecraft:item")!.itemStack, item.location);
    const raw = copy.getVelocity();
    copy.clearVelocity();
    copy.applyImpulse(before.velocity);
    for (const tag of item.getTags()) copy.addTag(tag);
    copy.nameTag = item.nameTag;
    for (const id of item.getDynamicPropertyIds()) copy.setDynamicProperty(id, item.getDynamicProperty(id));
    const control = { location: item.location };
    item.remove();
    const path = [];
    for (let i = 0; i < 4; i++) { path.push({ location: copy.location, velocity: copy.getVelocity() }); await wait(1); }
    out("respawn", { moving, before, control, raw, path, tags: copy.getTags(), name: copy.nameTag, value: copy.getDynamicProperty("probe:value"), amount: copy.getComponent("minecraft:item")!.itemStack.amount, score: attempt(() => world.scoreboard.getObjective("probe")!.getScore(copy)) });
    copy.remove();
  }
  // The undisturbed fall of the same item, for comparison.
  const free = drop("minecraft:stick", { x: 20.5, y: -50, z: 8.5 }, 7);
  free.applyImpulse({ x: 0.1, y: 0.2, z: 0 });
  await wait(3);
  const fall = [];
  for (let i = 0; i < 4; i++) { fall.push({ location: free.location, velocity: free.getVelocity() }); await wait(1); }
  out("fall", { fall });
  free.remove();
  // Respawning beside the player must not hand the stack over twice.
  for (const cancel of [true, false]) {
    let blocked = cancel;
    const handler = world.beforeEvents.entityItemPickup.subscribe(event => { if (blocked) event.cancel = true; });
    player.getComponent("minecraft:inventory")!.container.clearAll();
    player.teleport({ x: 24.5, y: -60, z: 8.5 });
    await wait(5);
    let item = drop("minecraft:diamond", player.location, 3);
    for (let i = 0; i < 12; i++) {
      await wait(1);
      if (!item.isValid) break;
      const next = dim().spawnItem(item.getComponent("minecraft:item")!.itemStack, item.location);
      item.remove();
      item = next;
    }
    const whileBlocked = item.isValid;
    blocked = false;
    await wait(20);
    const inventory = player.getComponent("minecraft:inventory")!.container;
    let total = 0;
    for (let i = 0; i < inventory.size; i++) total += inventory.getItem(i)?.amount ?? 0;
    out("pickup", { cancel, whileBlocked, total, left: dim().getEntities({ type: ITEM }).filter(entity => entity.getComponent("minecraft:item")!.itemStack.typeId === "minecraft:diamond").length });
    world.beforeEvents.entityItemPickup.unsubscribe(handler);
  }
  // Which entity stays when stacks merge.
  for (const order of ["old first", "new first"]) {
    const old = drop("minecraft:emerald", { x: 28.5, y: -59.8, z: order === "old first" ? 8.5 : 8.9 }, 2);
    await wait(30);
    const fresh = drop("minecraft:emerald", { x: 28.5, y: -59.8, z: 8.7 }, order === "old first" ? 3 : 1);
    await wait(60);
    out("merge", { order, old: old.isValid ? old.getComponent("minecraft:item")!.itemStack.amount : null, fresh: fresh.isValid ? fresh.getComponent("minecraft:item")!.itemStack.amount : null });
    for (const item of [old, fresh]) if (item.isValid) item.remove();
  }
  // How items enter the world.
  for (const [how, command] of [["spawnItem", undefined], ["setblock destroy", "setblock 4 -55 4 air destroy"], ["loot spawn", "loot spawn 4 -55 4 loot \"entities/cow\""]] as const) {
    if (how === "setblock destroy") dim().runCommand("setblock 4 -55 4 cobblestone");
    const known = new Set(dim().getEntities({ type: ITEM }).map(entity => entity.id));
    const tick = system.currentTick;
    if (command) out("command", { how, result: attempt(() => dim().runCommand(command).successCount) });
    else drop("minecraft:stick", { x: 4.5, y: -55, z: 4.5 });
    const items = dim().getEntities({ type: ITEM }).filter(entity => !known.has(entity.id));
    await wait(2);
    for (const item of items) out("spawn event", { how, delay: (spawned.get(item.id)?.tick ?? NaN) - tick, cause: spawned.get(item.id)?.cause ?? null, loaded: loaded.has(item.id) });
    for (const item of items) if (item.isValid) item.remove();
  }
}

/** Unloads a chunk with an item and reads what was saved while it left. */
async function unload() {
  const far = { x: 200.5, y: -59.5, z: 200.5 };
  dim().runCommand("tickingarea add 196 -60 196 204 -60 204 far");
  while (!dim().isChunkLoaded(far) || !dim().getBlock(far)) await wait(1);
  await wait(20);
  const item = drop("minecraft:apple", far);
  item.addTag("far");
  item.setDynamicProperty("probe:early", "drop");
  const id = item.id, start = system.currentTick;
  await wait(100);
  const removeArea = attempt(() => dim().runCommand("tickingarea remove far").successCount);
  while (item.isValid && system.currentTick < start + 2000) await wait(1);
  const gone = system.currentTick, valid = item.isValid, chunk = dim().isChunkLoaded(far);
  await wait(400);
  out("unload", { gone: gone - start, valid, chunk, spawn: world.getDefaultSpawnLocation(), removeArea, removed: removed.get(id) ? { tick: removed.get(id)!.tick - start, before: removed.get(id)!.before } : null });
  dim().runCommand("tickingarea add 196 -60 196 204 -60 204 far");
  while (!world.getEntity(id)?.isValid && system.currentTick < gone + 3000) await wait(1);
  const back = system.currentTick;
  const entity = world.getEntity(id);
  out("reload", { back: back - start, found: !!entity, ids: attempt(() => entity?.getDynamicPropertyIds()), early: attempt(() => entity?.getDynamicProperty("probe:early")), saved: attempt(() => entity?.getDynamicProperty(saved)), event: loaded.has(id) ? loaded.get(id)! - start : null });
  return { entity, start, gone, back };
}

/** Five minutes: the native lifetime with and without a pause out of the loaded area. */
async function lifetime() {
  const watch = async (how: string, item: Entity, start: number, extra: object = {}) => {
    const { id } = item;
    while (item.isValid) await wait(1);
    out("lifetime", { how, removed: (removed.get(id)?.tick ?? NaN) - start, ...extra });
  };
  dim().runCommand("setblock 4 -55 28 cobblestone");
  const known = new Set(dim().getEntities({ type: ITEM }).map(entity => entity.id));
  const start = system.currentTick;
  dim().runCommand("setblock 4 -55 28 air destroy");
  const broken = dim().getEntities({ type: ITEM }).filter(entity => !known.has(entity.id))[0]!;
  // A younger stack joins an older, larger one.
  const merged = drop("minecraft:emerald", { x: 28.5, y: -59.8, z: 20.5 }, 5), mergeStart = system.currentTick;
  const merge = watch("merged 2000 ticks later", merged, mergeStart);
  system.runTimeout(() => { drop("minecraft:emerald", { x: 28.5, y: -59.8, z: 20.7 }, 1); }, 2000);
  system.runTimeout(() => out("merged", { amount: merged.isValid ? merged.getComponent("minecraft:item")!.itemStack.amount : null }), 2100);
  const { entity, start: far, gone, back } = await unload();
  await merge;
  await Promise.all([watch("broken block", broken, start), entity ? watch("unloaded", entity, far, { away: back - gone }) : Promise.resolve()]);
}

/** Twenty minutes: whether repeating entity_born restarts the growth. */
async function growth() {
  // Penned in and persistent: earlier runs lost the cows between 4000 and 30000 ticks.
  dim().runCommand("gamerule domobspawning false");
  const spawn = (x: number) => {
    dim().runCommand(`fill ${x - 1} -60 27 ${x + 1} -58 29 glass`);
    dim().runCommand(`fill ${x} -60 28 ${x} -59 28 air`);
    const cow = dim().spawnEntity("minecraft:cow", { x: x + 0.5, y: -60, z: 28.5 }, { initialPersistence: true });
    cow.triggerEvent("minecraft:entity_born");
    return cow;
  };
  const plain = spawn(10), repeated = spawn(14), regrown = spawn(18), start = system.currentTick;
  const lost = (id: string, how: string) => { const name = [plain, repeated, regrown].findIndex(cow => cow.id === id); if (name >= 0) out("growth lost", { name: ["plain", "repeated", "regrown"][name], how, ticks: system.currentTick - start }); };
  world.afterEvents.entityDie.subscribe(({ deadEntity, damageSource }) => lost(deadEntity.id, damageSource.cause));
  world.afterEvents.entityRemove.subscribe(({ removedEntityId }) => lost(removedEntityId, "removed"));
  await wait(5); // Events change the components after the tick.
  system.runTimeout(() => repeated.triggerEvent("minecraft:entity_born"), 4000);
  system.runTimeout(() => { regrown.triggerEvent("minecraft:ageable_grow_up"); regrown.triggerEvent("minecraft:entity_born"); }, 4000);
  const result: Record<string, number> = {};
  while (Object.keys(result).length < 3 && system.currentTick < start + 30_000) {
    for (const [name, cow] of Object.entries({ plain, repeated, regrown })) if (result[name] === undefined && cow.isValid && !baby(cow)) {
      result[name] = system.currentTick - start;
      out("growth", { name, ticks: result[name], events: grown.filter(row => row.id === cow.id).map(row => [row.event, row.tick - start]) });
    }
    await wait(1);
  }
  for (const [name, cow] of Object.entries({ plain, repeated, regrown })) if (result[name] === undefined) out("growth", { name, ticks: null, valid: cow.isValid, baby: cow.isValid && baby(cow) });
}

const runs: Record<string, () => Promise<unknown>> = {
  quick: async () => { await mobs(); await respawn(); },
  unload, lifetime, growth,
  keep: async () => { drop("minecraft:bone", { x: 28.5, y: -59.5, z: 28.5 }).addTag("kept"); },
};
system.afterEvents.scriptEventReceive.subscribe(({ id, message }) => {
  if (id !== "probe:age") return;
  runs[message]!().then(() => console.log(`AGE_DONE ${message}`), error => console.log(`AGE_ERROR ${message} ${error} ${error?.stack}`));
});
