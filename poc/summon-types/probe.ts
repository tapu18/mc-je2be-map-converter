import { ItemStack, system, world, type Entity } from "@minecraft/server";

import { structures } from "./structures.ts";

// #964: which of the types `summon` rejects can scripts spawn, and how long do they stay?
const out = (row: object) => console.warn("SUMMON_ROW " + JSON.stringify(row));
const wait = (ticks: number) => new Promise<void>(resolve => { system.runTimeout(resolve, ticks); });
const samples = [0, 1, 2, 5, 10, 20, 40, 100, 200];
const round = ({ x, y, z }: { x: number; y: number; z: number }) => [x, y, z].map(n => Math.round(n * 1000) / 1000);

async function follow(name: string, spawn: () => Entity, motion?: { x: number; y: number; z: number }): Promise<void> {
  let entity: Entity;
  try {
    entity = spawn();
    entity.addTag("probe");
    if (motion) { entity.clearVelocity(); entity.applyImpulse(motion); }
  } catch (error) { out({ name, error: String(error) }); return; }
  const path: Record<number, unknown> = {};
  let last = 0;
  for (const at of samples) {
    if (at > last) await wait(at - last);
    last = at;
    if (!entity.isValid) { path[at] = null; break; }
    path[at] = { at: round(entity.location), velocity: round(entity.getVelocity()), tag: entity.hasTag("probe") };
  }
  out({ name, type: entity.isValid ? entity.typeId : undefined, path });
  if (entity.isValid) entity.remove();
}

system.afterEvents.scriptEventReceive.subscribe(({ id }) => {
  if (id !== "probe:summon") return;
  void (async () => {
    const dimension = world.getDimension("overworld");
    dimension.runCommand("fill 0 -60 0 60 -60 60 stone");
    const types = `area_effect_cloud breeze_wind_charge_projectile dragon_fireball ender_pearl eye_of_ender_signal falling_block fireball fishing_hook item
      lingering_potion llama_spit ominous_item_spawner painting shulker_bullet small_fireball splash_potion thrown_trident wither_skull evocation_illager boat`.split(/\s+/);
    const jobs = types.map((type, i) => follow(type, () => dimension.spawnEntity(`minecraft:${type}` as never, { x: 4.5 + 8 * (i % 7), y: -50, z: 4.5 + 16 * Math.floor(i / 7) })));
    const moving = ["thrown_trident", "shulker_bullet", "fireball"].map((type, i) => follow(type + " moving", () =>
      dimension.spawnEntity(`minecraft:${type}` as never, { x: 8.5 + 16 * i, y: -50, z: 56.5 }), { x: 0.5, y: 0.25, z: 0 }));
    for (const variant of ["oak", "birch", "cherry", "bamboo"]) jobs.push(follow("boat " + variant, () => {
      const boat = dimension.spawnEntity("minecraft:boat", { x: 58.5, y: -58, z: 4.5 + 8 * ["oak", "birch", "cherry", "bamboo"].indexOf(variant) });
      const component = boat.getComponent("minecraft:variant");
      out({ name: "boat variant " + variant, value: component?.value ?? null, components: boat.getComponents().map(c => c.typeId), item: new ItemStack(`minecraft:${variant}_${variant === "bamboo" ? "raft" : "boat"}`).typeId });
      return boat;
    }));
    const loaded = structures.map(({ name, type }, i) => follow("structure " + name, () => {
      const at = { x: 4 + 8 * (i % 7), y: -40, z: 4 + 16 * Math.floor(i / 7) };
      const before = new Set(dimension.getEntities({ location: at, maxDistance: 6 }).map(entity => entity.id));
      world.structureManager.place(`probe:${name}`, dimension, at, { includeBlocks: false });
      const placed = dimension.getEntities({ location: at, maxDistance: 6 }).filter(entity => !before.has(entity.id));
      out({ name: "placed " + name, types: placed.map(entity => entity.typeId), components: placed[0]?.getComponents().map(c => c.typeId) });
      if (placed.length !== 1 || placed[0]!.typeId !== "minecraft:" + type) throw Error("not placed");
      return placed[0]!;
    }, name.endsWith("_moving") ? { x: 0.5, y: 0.25, z: 0 } : undefined));
    // An impulse against gravity in every tick stands for Java's NoGravity.
    const floating = [0, 0.2].map((x, i) => {
      const bullet = { x: 40, y: -30, z: 4 + 8 * i };
      const hover = (entity: Entity) => { const run = system.runInterval(() => { if (entity.isValid) entity.applyImpulse({ x: 0, y: 0.04, z: 0 }); else system.clearRun(run); }, 1); return entity; };
      return [follow(`item floating ${x}`, () => hover(dimension.spawnItem(new ItemStack("minecraft:stick"), { x: 4.5, y: -30, z: 4.5 + 8 * i })), { x, y: 0, z: 0 }),
        follow(`item free ${x}`, () => dimension.spawnItem(new ItemStack("minecraft:stick"), { x: 4.5, y: -30, z: 24.5 + 8 * i }), { x, y: 0, z: 0 }),
        follow(`shulker_bullet floating ${x}`, () => {
          world.structureManager.place("probe:shulker_bullet", dimension, bullet, { includeBlocks: false });
          return hover(dimension.getEntities({ type: "minecraft:shulker_bullet", location: bullet, maxDistance: 3 })[0]!);
        }, { x, y: 0, z: 0 })];
    });
    await Promise.all([...jobs, ...moving, ...loaded, ...floating.flat()]);
  })().catch(error => out({ name: "error", error: String(error) })).finally(() => console.warn("SUMMON_DONE"));
});
