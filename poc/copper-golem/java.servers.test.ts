// #1136: 銅ゴーレムが箱から取った独自データ付きの紙を、Java で読む・止める・渡す・酸化させるとどうなるか。
// JE2BE_GOLEM_RESULTS=1 を付けると results.java.json を書き直す。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JavaServer } from "@je2be/bridge";
import { expect, it } from "vitest";

const resultsFile = new URL("./results.java.json", import.meta.url);
const golem = "@e[tag=golem,limit=1]";
const held = `if data entity @s equipment.mainhand.components."minecraft:custom_data"{id:"note"}`;
const paper = `{Slot:0b,id:"minecraft:paper",count:1,components:{"minecraft:custom_data":{id:"note"},"minecraft:lore":["hint"]}}`;
const functions: Record<string, string> = {
  // A golem tagged far stops 5 blocks from the source, and one tagged near stops while it uses the destination.
  tick: `execute as @e[tag=far] at @s ${held} positioned 3.5 -60 8.5 if entity @s[distance=5..] run function probe:stop
execute as @e[tag=near] at @s ${held} positioned 20.5 -60 8.5 if entity @s[distance=..2] run function probe:near`,
  // It stands still while it puts the item in, so 20 still ticks are in the middle of that.
  near: `execute store result score x golem run data get entity @s Pos[0] 1000
execute store result score z golem run data get entity @s Pos[2] 1000
scoreboard players add still golem 1
execute unless score x golem = lastX golem run scoreboard players set still golem 0
execute unless score z golem = lastZ golem run scoreboard players set still golem 0
scoreboard players operation lastX golem = x golem
scoreboard players operation lastZ golem = z golem
execute if score still golem matches 20 run function probe:stop`,
  stop: `data modify entity @s NoAI set value true
tag @s add stopped
tag @s remove far
tag @s remove near`,
};

function datapack(): string {
  const root = mkdtempSync(join(tmpdir(), "je2be-golem-"));
  const put = (path: string, text: string) => { const file = join(root, path); mkdirSync(dirname(file), {recursive: true}); writeFileSync(file, text); };
  put("pack.mcmeta", JSON.stringify({pack: {description: "#1136", min_format: [94, 1], max_format: 999}}));
  for (const [name, text] of Object.entries(functions)) put(`data/probe/function/${name}.mcfunction`, text + "\n");
  put("data/minecraft/tags/function/tick.json", JSON.stringify({values: ["probe:tick"]}));
  return root;
}

it("records how Java handles the item, NoAI and weather_state of a copper golem", async () => {
  const pack = datapack();
  const results: Record<string, unknown> = {};
  const java = await JavaServer.startCarpet({datapacks: [pack]});
  try {
    const run = (command: string) => java.exec(command);
    const passes = async (command: string) => /^Test passed/.test(await run(`execute ${command}`));
    const until = async (what: string, test: () => Promise<boolean>) => {
      const end = Date.now() + 60_000;
      while (!await test()) { if (Date.now() > end) throw Error("timeout: " + what); await new Promise(r => setTimeout(r, 50)); }
    };
    const ticks = async (n: number) => {
      const now = async () => Number(/(\d+)/.exec(await run("time query gametime"))![1]);
      const end = await now() + n;
      await until(`${n} ticks`, async () => await now() >= end);
    };
    const data = async (path: string, target = `entity ${golem}`) => (await run(`data get ${target} ${path}`)).replace(/^.*? data: /, "").replace(/^Found no elements.*$/, "none");
    const reset = async (tag: string, item = true) => {
      await run("kill @e[tag=golem]"); await run("kill @e[type=item]");
      await run("fill 2 -60 6 22 -57 10 barrier"); await run("fill 3 -60 7 21 -58 9 air");
      await run(`setblock 3 -60 8 waxed_copper_chest[facing=east]{Items:[${item ? paper : ""}]}`);
      await run("setblock 20 -60 8 chest[facing=west]");
      await run(`summon copper_golem 5.5 -60 8.5 {Tags:[golem,${tag}],Invulnerable:true}`);
    };
    const holds = () => passes(`as ${golem} ${held}`);
    const moved = async (n: number) => { const from = await data("Pos"); await ticks(n); return from !== await data("Pos"); };
    const statue = async () => {
      for (const id of ["oxidized_copper_golem_statue", "waxed_oxidized_copper_golem_statue"]) {
        if (/Successfully filled/.test(await run(`fill 3 -60 7 21 -58 9 air replace ${id}`))) return id;
      }
      return "none";
    };
    await run("scoreboard objectives add golem dummy");
    await run("forceload add 0 0 31 31");
    await run("gamerule random_tick_speed 0");
    await run("gamerule spawn_mobs false");
    await run("kill @e[type=!player]");

    await reset("free");
    await until("pickup", holds);
    results.held = {mainhand: await data("equipment"), source: await data("Items", "block 3 -60 8")};
    await until("delivery", async () => !await holds());
    results.delivered = {mainhand: await data("equipment"), target: await data("Items", "block 20 -60 8")};

    const player = "GolemBot";
    await java.spawnFakePlayer(player, [12.5, -60, 2.5]);
    for (const tag of ["far", "near"]) {
      await reset(tag);
      await until("stop", () => passes("if entity @e[tag=stopped]"));
      await ticks(10);
      const result: Record<string, unknown> = {noAI: await data("NoAI"), moved: await moved(200), held: await holds(), target: await data("Items", "block 20 -60 8")};
      if (tag === "far") {
        await run("execute at @e[tag=stopped] run setblock ~ ~2 ~ air");
        await run(`execute at @e[tag=stopped] run teleport ${player} ~-2 ~ ~`);
        await run(`clear ${player}`);
        const pos = (await data("Pos")).match(/-?[\d.]+/g)!.map(Number) as [number, number, number];
        await java.rightClickFakePlayer(player, [pos[0], pos[1] + 0.5, pos[2]]);
        await until("hand over", async () => !await holds());
        result.after = {mainhand: await data("equipment"), noAI: await data("NoAI")};
        await ticks(60);
        result.item = {player: await data("Inventory", `entity ${player}`), ground: await passes("if entity @e[type=item]")};
        await run(`teleport ${player} 12.5 -60 2.5`);
      }
      results[tag === "far" ? "stopFar" : "stopNextToTarget"] = result;
    }

    const states: Record<string, unknown> = results.weather = {};
    await reset("free", false);
    states.initial = await data("weather_state");
    for (const value of ["exposed", "weathered", "oxidized", "rusty"]) {
      const set = await run(`data modify entity ${golem} weather_state set value "${value}"`);
      states[value] = {set: /^Modified/.test(set), read: await data("weather_state")};
    }
    const turns: Record<string, unknown> = results.statue = {};
    for (const [label, noAI] of [["moving", false], ["stopped", true]] as const) {
      await reset("free", true);
      await until("pickup", holds);
      // #1292: Java turns an oxidized golem into a statue only where its block is air. A golem standing on the
      // source chest (y -59.125) never turns, so wait until it steps off before stopping it.
      await until("off the chest", () => passes(`at ${golem} if block ~ ~ ~ air`));
      await run(`data modify entity ${golem} NoAI set value ${noAI}`);
      // Nowhere to deliver, so the moving golem keeps the paper.
      await run("setblock 20 -60 8 air");
      await run(`data modify entity ${golem} weather_state set value "oxidized"`);
      // Read soon after the golem is gone: the dropped paper despawns 6000 ticks after the drop.
      for (let n = 0; n < 60 && await passes(`if entity ${golem}`); n++) {
        await run("tick sprint 100");
        await until("sprint", async () => !/sprinting/i.test(await run("tick query")));
      }
      turns[label] = {alive: await passes(`if entity ${golem}`), weather: await data("weather_state").catch(() => "gone"), block: await statue(),
        ground: await passes(`as @e[type=item] if data entity @s Item.components."minecraft:custom_data"{id:"note"}`)};
    }

    // A 1x1 painting above two wall signs becomes 1x2 and moves down.
    await run("fill 4 -60 18 4 -54 18 stone");
    await run("fill 4 -60 17 4 -59 17 oak_wall_sign[facing=north]");
    await run('summon painting 4 -58 17 {Tags:[art],block_pos:[I;4,-58,17],facing:2b,variant:"minecraft:alban"}');
    const art = async () => ({pos: await data("Pos", "entity @e[tag=art,limit=1]"), block: await data("block_pos", "entity @e[tag=art,limit=1]"), variant: await data("variant", "entity @e[tag=art,limit=1]")});
    const before = await art();
    const set = await run('data modify entity @e[tag=art,limit=1] variant set value "minecraft:graham"');
    const changed = await art();
    await run("execute as @e[tag=art] at @s run tp @s ~ ~-2 ~");
    const lowered = await art();
    await ticks(200);
    results.painting = {before, set: /^Modified/.test(set), changed, lowered, later: await passes("if entity @e[tag=art]") ? await art() : "gone"};
  } finally {
    await java.stop();
    rmSync(pack, {recursive: true, force: true});
    if (process.env.JE2BE_GOLEM_RESULTS) writeFileSync(resultsFile, JSON.stringify(results, null, 2) + "\n");
  }
  expect(results).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
});
