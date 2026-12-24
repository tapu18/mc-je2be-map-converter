import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectWarnings, convertWorld, DEFAULT_CHUNKER_FORMAT } from "@je2be/converter";
import type { BedrockServer } from "./bedrock.ts";
import { JavaServer } from "./java.ts";
import { paths } from "./paths.ts";
import { withSimulatedPlayer } from "./simulated-player.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { chunker: { version: string } };
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);

async function count(bds: BedrockServer, command: string): Promise<number> {
  const reply = await bds.exec(command);
  return reply.ok ? reply.result!.successCount : 0;
}

// BE's spawners ignore doMobSpawning, so a Java world that saved spawner_blocks_work = false would start spawning (#898).
it("stops the spawners of a world that saved spawner_blocks_work = false", async () => {
  const work = mkdtempSync(join(paths.servers, "stopped-spawners-"));
  try {
    const java = await JavaServer.startCarpet({ forceload: [0, 0, 31, 31] });
    const world = java.worldDirectory;
    try {
      const pigs = async () => Number(/Count: (\d+)/.exec(await java.exec("execute if entity @e[type=pig]"))?.[1] ?? 0);
      for (const command of ["time set day", "gamerule advance_time false", "gamerule spawn_mobs false", "gamerule spawner_blocks_work false"]) await java.exec(command);
      expect(await java.exec(`setblock 8 -60 16 spawner{SpawnData:{entity:{id:"minecraft:pig"}},MinSpawnDelay:20,MaxSpawnDelay:40,Delay:20s,SpawnCount:2,SpawnRange:3,RequiredPlayerRange:16,MaxNearbyEntities:6}`))
        .toContain("Changed the block");
      await java.spawnFakePlayer("Probe", [8.5, -59, 8.5]);
      await java.exec("gamemode survival Probe");
      // Nothing spawns while the rule is off: the spawner's delay (20 to 40 ticks) passes several times.
      await java.waitGameTicks(100);
      expect(await pigs()).toBe(0);
      await java.exec("gamerule spawner_blocks_work true");
      await expect.poll(pigs, { timeout: 15_000 }).toBeGreaterThan(0);
      await java.exec("gamerule spawner_blocks_work false");
      await java.exec("kill @e[type=pig]");
      await java.exec("kill @e[type=item]");
      await java.exec("player Probe kill");
      // A dying pig would be saved and placed again in BE.
      await expect.poll(pigs, { timeout: 5000 }).toBe(0);
      // The death animation lasts 20 ticks.
      await java.waitGameTicks(30);
    } finally { await java.stop(); }

    const spawned = async (dir: string, wait: (pigs: () => Promise<number>, bds: BedrockServer) => Promise<void>) => withSimulatedPlayer("Probe", async bds => {
      for (const command of ["gamerule domobspawning false", "gamemode survival Probe", "time set noon", "testforblock 8 -60 16 mob_spawner"]) expect(await count(bds, command), command).toBe(1);
      await wait(() => count(bds, "testfor @e[type=pig]"), bds);
    }, dir);
    const baseline = join(work, "baseline");
    execFileSync(paths.java, ["-jar", chunkerJar, "-i", world, "-f", DEFAULT_CHUNKER_FORMAT, "-o", baseline], { stdio: "pipe", timeout: 120_000 });
    await spawned(baseline, async pigs => { await expect.poll(pigs, { timeout: 20_000 }).toBeGreaterThan(0); });

    const converted = join(work, "converted");
    const report = convertWorld(world, converted, { java: paths.java, chunkerJar });
    expect(report.gameRules).toMatchObject({ issues: [], covered: [{ name: "minecraft:spawner_blocks_work", value: false }] });
    expect(report.entities.scheduled).toBe(0);
    expect(collectWarnings(report).filter(warning => warning.area === "game_rule")).toEqual([]);
    // The spawner's delay (20 to 40 ticks) passes several times.
    await spawned(converted, async (pigs, bds) => { await bds.waitTicks(300); expect(await pigs()).toBe(0); });
  } finally { rmSync(work, { recursive: true, force: true }); }
}, 240_000);

// The report calls these differences harmless or names these limits (rules.ts, initial-game-rules.ts).
it("measures the BE behavior behind the reasons of unsupported rules", async () => {
  await withSimulatedPlayer("Probe", async bds => {
    const run = async (command: string) => expect(await count(bds, command), command).toBe(1);
    for (const command of ["gamerule domobspawning false", "gamerule randomtickspeed 0", "fill 20 -60 4 30 -50 4 stone",
      'setblock 25 -55 5 vine ["vine_direction_bits"=4]', "fill 0 0 0 31 31 31 stone"]) await run(command);
    // max_block_modifications: 32 * 32 * 33 blocks are over the fixed limit of 32768.
    expect(await count(bds, "fill 0 0 0 31 32 31 stone")).toBe(0);

    // max_entity_cramming: Java damages cows beyond 24 in one block.
    for (const at of ["20 -60 19", "20 -60 21", "19 -60 20", "21 -60 20", "20 -59 19", "20 -59 21", "19 -59 20", "21 -59 20"]) await run(`setblock ${at} glass`);
    for (let i = 0; i < 40; i++) await run("summon cow 20.5 -60 20.5");
    const vines = async () => {
      let found = 0;
      for (let x = 20; x <= 30; x++) for (let y = -60; y <= -49; y++) found += await count(bds, `testforblock ${x} ${y} 5 vine`);
      return found;
    };
    // Cramming would damage the cows every tick; 200 ticks are enough for 40 cows to die.
    await bds.waitTicks(200);
    expect(await count(bds, "testfor @e[type=cow]")).toBe(40);

    // spread_vines: no growth without random ticks.
    expect(await vines()).toBe(1);
    await run("gamerule randomtickspeed 1000");
    await expect.poll(vines, { timeout: 30_000, interval: 1000 }).toBeGreaterThan(1);
  });
}, 120_000);
