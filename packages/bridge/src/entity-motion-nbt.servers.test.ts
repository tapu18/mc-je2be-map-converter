import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {expect, it} from "vitest";
import {JavaServer, paths} from "./index.ts";

it("records Java 26.3 fall distance and sleep phases (#1058)", async () => {
  const pack = mkdtempSync(join(paths.servers, "java-motion-nbt-"));
  const player = "MotionProbe";
  let java: JavaServer | undefined;
  try {
    const tags = join(pack, "data/minecraft/tags/function");
    const functions = join(pack, "data/motion/function");
    mkdirSync(tags, {recursive: true});
    mkdirSync(functions, {recursive: true});
    writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({pack: {description: "#1058", min_format: 121, max_format: 121}}));
    writeFileSync(join(tags, "tick.json"), JSON.stringify({values: ["motion:tick"]}));
    const append = `data modify storage motion:probe ticks append from entity ${player} SleepTimer`;
    writeFileSync(join(functions, "tick.mcfunction"), [
      `execute if entity ${player} if data storage motion:probe ticks[0] unless data storage motion:probe ticks[123] run ${append}`,
      `execute if entity @a[name=${player},nbt=!{SleepTimer:0s}] if data storage motion:probe ticks unless data storage motion:probe ticks[0] run ${append}`,
    ].join("\n") + "\n");
    const server = java = await JavaServer.startCarpet({datapacks: [pack], forceload: [0, 0, 15, 15]});
    const run = (line: string) => server.exec(line);
    const data = (target: string, key: string) => run(`data get entity ${target} ${key}`);
    await run("gamerule minecraft:fall_damage false");
    await run("fill 0 89 0 15 89 15 stone");
    await run("tick freeze");
    const stand = "@e[tag=fall,limit=1]";
    await run('summon armor_stand 12.5 150 8.5 {Tags:["fall"]}');
    expect(await data(stand, "fall_distance")).toMatch(/: 0\.0d$/);
    expect(await data(stand, "FallDistance")).toContain("Found no elements");
    expect(await data(stand, "SleepTimer")).toContain("Found no elements");
    await run("tick step 34");
    await expect.poll(() => data(stand, "fall_distance"), {timeout: 6_000}).toMatch(/: 35\.\d+d$/);
    const before = await data(stand, "fall_distance");
    await run(`tp ${stand} 13.5 120 8.5`);
    expect(await data(stand, "fall_distance")).toBe(before);
    await run("tick step 42");
    await expect.poll(() => data(stand, "fall_distance"), {timeout: 6_000}).toMatch(/: 0\.0d$/);
    expect(await data(stand, "Pos[1]")).toMatch(/: 90\.0d$/);
    await run("tick unfreeze");

    await run("time set midnight");
    await run("setblock 7 90 8 red_bed[facing=east,part=foot]");
    await run("setblock 8 90 8 red_bed[facing=east,part=head]");
    await server.spawnFakePlayer(player, [7.5, 90, 6.5]);
    expect(await data(player, "SleepTimer")).toMatch(/: 0s$/);
    const trace = async () => [...(await run("data get storage motion:probe ticks")).matchAll(/(\d+)s/g)].map(m => Number(m[1]));
    await run("data modify storage motion:probe ticks set value []");
    await server.rightClickFakePlayer(player, [7.5, 90.3, 8.5]);
    await expect.poll(async () => (await trace()).length, {timeout: 12_000}).toBe(124);
    expect((await trace()).filter(n => n > 0)).toEqual(Array.from({length: 109}, (_, i) => i + 1));
    expect(await data(player, "SleepTimer")).toMatch(/: 0s$/);

    await run("time set midnight");
    await server.moveFakePlayer(player, [7.5, 90, 6.5]);
    await server.rightClickFakePlayer(player, [7.5, 90.3, 8.5]);
    await expect.poll(() => data(player, "SleepTimer")).toMatch(/: [1-9]\d?s$/);
    await run("setblock 7 90 8 air");
    await expect.poll(() => data(player, "SleepTimer")).toMatch(/: 0s$/);
  } finally {
    await java?.stop();
    rmSync(pack, {recursive: true, force: true});
  }
});
