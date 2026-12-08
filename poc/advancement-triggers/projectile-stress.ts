// Reproduces #622: repeats the projectile shot of probe.ts against fresh cows and tallies, per cow,
// whether it spawned as a baby and the tick of the first hit of each of four shots ("miss" if none in 8 ticks).
// Message: comma-separated modes. `random` spawns the cow without a spawn event (as probe.ts did before #622);
// `adult` passes `spawnEvent: "minecraft:spawn_adult"`; `adult-tp` also teleports the cow back before each shot,
// because a cow that panics from the previous hits can walk off the platform.
import { GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";

const hitTick = new Map<string, number>();
world.afterEvents.entityHurt.subscribe(e => {
  if (e.damageSource.cause === "projectile" && !hitTick.has(e.hurtEntity.id)) hitTick.set(e.hurtEntity.id, system.currentTick);
});

system.afterEvents.scriptEventReceive.subscribe(async ({ id, message }) => {
  if (id !== "probe:projectile-stress") return;
  const dim = world.getDimension("overworld");
  const origin = { x: 8.5, y: 80, z: 8.5 };
  dim.runCommand("fill 5 79 5 16 79 16 stone");
  const bot = spawnSimulatedPlayer({ ...origin, dimension: dim }, "ProjectileStress", GameMode.Survival);
  await system.waitTicks(4);
  const counts: Record<string, Record<string, number>> = {};
  for (let i = 0; i < 40; i++) {
    for (const mode of message.split(",")) {
      const cow = dim.spawnEntity("minecraft:cow", { ...origin, z: 10.5 }, mode.startsWith("adult") ? { spawnEvent: "minecraft:spawn_adult" } : undefined);
      const baby = cow.getComponent("minecraft:is_baby") !== undefined;
      await system.waitTicks(20);
      const pattern: string[] = [];
      for (let shot = 0; shot < 4; shot++) {
        hitTick.delete(cow.id);
        if (mode === "adult-tp") cow.teleport({ ...origin, z: 10.5 });
        const t0 = system.currentTick;
        const { x, y, z } = cow.location;
        const at = (v: { x: number; y: number; z: number }) => [v.x, v.y, v.z].map(n => n.toFixed(2)).join(",");
        const before = `${at(cow.location)} v ${at(cow.getVelocity())}`;
        const arrow = dim.spawnEntity("minecraft:arrow", { x, y: y + 0.8, z: z - 2 });
        const projectile = arrow.getComponent("minecraft:projectile")!;
        projectile.owner = bot;
        projectile.shoot({ x: 0, y: 0, z: 2 });
        await system.waitTicks(8);
        const hit = hitTick.get(cow.id);
        pattern.push(hit === undefined ? "miss" : String(hit - t0));
        if (hit === undefined) console.log(`PROJECTILE_STRESS_MISS ${mode} i=${i} shot=${shot} cow ${before} -> ${at(cow.location)}`);
        if (arrow.isValid) arrow.remove();
        cow.getComponent("minecraft:health")!.resetToMaxValue();
        await system.waitTicks(12);
      }
      const key = `${baby ? "baby" : "adult"} ${pattern.join("/")}`;
      const tally = counts[mode] ??= {};
      tally[key] = (tally[key] ?? 0) + 1;
      cow.remove();
    }
  }
  console.log("PROJECTILE_STRESS_DONE " + JSON.stringify(counts));
  bot.disconnect();
});
