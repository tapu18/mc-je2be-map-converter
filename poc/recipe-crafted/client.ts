// #1633: Beta APIs 無効の BDS に接続クライアントを参加させ、変換したワールドで実際にクラフトして、recipe_crafted の達成を
// Java の記録（packages/runtime-host/src/recipe-crafted.java.json）と照合する。GameTest は使わない。CI では流さない。
// 実行方法は docs/findings/04-Script-API/1633-recipe-crafted.md。
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { craftDatapack, craftNames, craftResult, craftTrials, undetectedCrafts } from "../../packages/bridge/src/scenario/runtime-host/recipe-crafted.ts";
import type { Scenario } from "../../packages/bridge/src/scenario/types.ts";
import { prepareClientServers } from "../protocol-client.ts";
import { CraftClient, cursor, gridStart, table } from "./craft-client.ts";

type Results = Record<string, Record<string, number>>;
const name = "CraftProbe";
const java = JSON.parse(readFileSync(new URL("../../packages/runtime-host/src/recipe-crafted.java.json", import.meta.url), "utf8")) as Results;

const servers = await prepareClientServers();
const client = new CraftClient(name);
const { BedrockServer } = await import("../../packages/bridge/src/bedrock.ts");
const { buildConvertedWorld } = await import("../../packages/bridge/src/scenario/run.ts");
let converted: Awaited<ReturnType<typeof buildConvertedWorld>> | undefined, bds: InstanceType<typeof BedrockServer> | undefined;
try {
  const scenario = {id: "recipe-crafted", description: "recipe_crafted（#1633）", actions: [], observe: {}, datapack: craftDatapack,
    setup: ["gamerule spawn_mobs false", ...craftNames.map(id => `scoreboard objectives add ${id} dummy`)]} as Scenario;
  converted = await buildConvertedWorld(scenario, []);
  const server = bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve", betaApis: false});
  await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "init");
  await client.join(servers.port());
  const run = async (command: string) => { const response = await server.exec(command); assert.ok(response.ok, `${command}: ${JSON.stringify(response)}`); };
  await run(`gamemode survival ${name}`);
  await run("fill 6 -61 6 10 -61 12 stone");
  await run(`tp ${name} 8.5 -60 8.5`);
  await delay(1500);
  const scores = async () => {
    const {result} = await server.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
    return new Map((result ?? []).flatMap(row => row.scores.filter(({participant}) => participant === name).map(({score}) => [row.objective, score] as const)));
  };
  const at = `${table.x} ${table.y} ${table.z}`;
  const results: Results = {};
  let before = await scores();
  const only = process.argv.slice(2);
  const trials = Object.fromEntries(Object.entries({...craftTrials, recipe_book: craftTrials.table_click!, left_in_grid: craftTrials.table_click!})
    .filter(([trial]) => !only.length || only.includes(trial)));
  for (const [trial, {items, screen, lay, take, instead}] of Object.entries(trials)) {
    await run(`setblock ${at} ${screen === "table" ? "crafting_table" : "air"}`);
    await server.exec(`clear ${name}`);
    for (const [slot, [id, count]] of items.entries()) await run(`replaceitem entity ${name} slot.hotbar ${slot} ${id} ${count}`);
    await delay(400);
    const status: string[] = [];
    const [recipe, , count] = craftResult(trial), first = gridStart[screen];
    if (!instead) {
      await client.open(screen);
      if (trial === "recipe_book") status.push(await client.auto(recipe, ["minecraft:oak_planks", "minecraft:oak_planks"], [[0, 1], [0, 1]], 5, count));
      else {
        // Two items in each cell, of which one is crafted.
        for (const [slot, cell, laid] of lay) status.push(await client.move(slot, client.grid(first + cell), trial === "left_in_grid" ? laid + 1 : laid));
        const cells = lay.map(([, cell]) => first + cell);
        if (take === "throw") status.push(await client.craftAndDrop(recipe, cells, count));
        else if (take === "shift") status.push(await client.craft(recipe, cells, 5, {times: lay[0]![2], result: count}));
        else for (let i = 0; i < (take ?? 0); i++) status.push(await client.craft(recipe, cells, cursor, {result: count}));
        if (typeof take === "number") status.push(await client.move(cursor, 5, take * count));
        else if (!take) for (const [slot, cell, laid] of lay) status.push(await client.move(client.grid(first + cell), slot, laid));
      }
      await client.close();
    } else if (instead === "give") await run(`give ${name} stick 4`);
    // The player drops nothing here, so a chest broken nearby gives the stack to pick up.
    else if (instead === "pickup") {
      await run(`setblock ${at} chest`);
      await run(`replaceitem block ${at} slot.container 0 stick 4`);
      await run(`setblock ${at} air destroy`);
      await delay(700);
      await run(`tp @e[type=item] ${name}`);
      await delay(1500);
    }
    else if (instead === "furnace") {
      await run(`setblock ${at} furnace`);
      await run(`replaceitem block ${at} slot.container 2 stone 1`);
      await delay(400);
      await client.open("table");
      status.push(await client.takeFromContainer(2, 5, 1, "furnace_output"));
      await client.close();
    } else {
      await run(`setblock ${at} crafter ["orientation"="north_up"]`);
      for (const slot of [0, 3]) await run(`replaceitem block ${at} slot.container ${slot} oak_planks 1`);
      await run(`setblock ${table.x} ${table.y + 1} ${table.z} redstone_block`);
      await delay(1000);
      await run(`tp @e[type=item] ${name}`);
      await delay(1500);
      await run(`setblock ${table.x} ${table.y + 1} ${table.z} air`);
    }
    await delay(300);
    assert.deepEqual(status.filter(one => one !== "ok"), [], `${trial}: ${status}`);
    const now = await scores();
    results[trial] = Object.fromEntries(craftNames.flatMap(id => { const gained = (now.get(id) ?? 0) - (before.get(id) ?? 0); return gained ? [[id, gained]] : []; }));
    before = now;
    console.log(trial, JSON.stringify(results[trial]));
    await server.exec("kill @e[type=item]");
  }
  assert.deepEqual(server.log.filter(line => /Experiment\(s\) active|advancement event stopped/.test(line)), []);
  if (!only.length) writeFileSync(new URL("./results.client.json", import.meta.url), "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  const expected = Object.fromEntries(Object.keys(results).map(trial => [trial,
    Object.fromEntries(Object.entries(java[trial] ?? java.table_click!).filter(([id]) => !undetectedCrafts.includes(id)))]));
  assert.deepEqual(results, expected);
  console.log("matches Java");
} catch (error) {
  console.error(bds?.log.slice(-40).join("\n"));
  throw error;
} finally {
  client.leave();
  await bds?.stop();
  if (converted) rmSync(converted.work, {recursive: true, force: true});
  servers.dispose();
}
