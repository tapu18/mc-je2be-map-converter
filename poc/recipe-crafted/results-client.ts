// #1640: 接続クライアントで、結果にコンポーネントが付いたレシピを作り、持ち物を Java の記録
// （packages/runtime-host/src/recipe-results.java.json）と照合する。CI では流さない。実行方法は
// docs/findings/05-コマンドの意味の違い/1640-recipe-result-components.md。
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { resultDatapack, resultNames, resultTrials } from "../../packages/bridge/src/scenario/runtime-host/recipe-results.ts";
import type { Scenario } from "../../packages/bridge/src/scenario/types.ts";
import { prepareClientServers } from "../protocol-client.ts";
import { CraftClient, cursor, gridStart, table } from "./craft-client.ts";

type Results = Record<string, Record<string, number>>;
const name = "CraftProbe";
const java = JSON.parse(readFileSync(new URL("../../packages/runtime-host/src/recipe-results.java.json", import.meta.url), "utf8")) as Results;
// Operations that the comparison with Java does not repeat, by the trial whose items they end with.
const extra: Record<string, string> = {close_with_cursor: "table", cursor_waits: "table", recipe_book: "table", limited: "vanilla_grid", vanilla_id: "vanilla_grid"};

const servers = await prepareClientServers();
const client = new CraftClient(name);
const { BedrockServer } = await import("../../packages/bridge/src/bedrock.ts");
const { buildConvertedWorld } = await import("../../packages/bridge/src/scenario/run.ts");
let converted: Awaited<ReturnType<typeof buildConvertedWorld>> | undefined, bds: InstanceType<typeof BedrockServer> | undefined;
try {
  const scenario = {id: "recipe-results", description: "結果のコンポーネント（#1640）", actions: [], observe: {}, datapack: resultDatapack,
    setup: ["gamerule spawn_mobs false", ...resultNames.map(id => `scoreboard objectives add ${id} dummy`)]} as Scenario;
  converted = await buildConvertedWorld(scenario, []);
  const server = bds = await BedrockServer.start({world: converted.world, worldSettings: "preserve", betaApis: false});
  await server.waitForLog(line => line.includes("[je2be] initialized"), 30_000, "init");
  await client.join(servers.port());
  const run = async (command: string) => { const response = await server.exec(command); assert.ok(response.ok, `${command}: ${JSON.stringify(response)}`); };
  await run(`gamemode survival ${name}`);
  await run("fill 6 -61 6 10 -61 12 stone");
  await run(`tp ${name} 8.5 -60 8.5`);
  await delay(1500);
  const held = async () => {
    const {result} = await server.request<{objective: string; scores: {participant: string; score: number}[]}[]>("scores");
    return Object.fromEntries(resultNames.flatMap(id => { const score = result?.find(row => row.objective === id)?.scores.find(one => one.participant === name)?.score; return score ? [[id, score]] : []; }));
  };
  const at = `${table.x} ${table.y} ${table.z}`;
  const results: Results = {}, waiting: Results = {};
  let crafted = 0;
  const only = process.argv.slice(2);
  for (const trial of [...Object.keys(resultTrials), ...Object.keys(extra)].filter(one => !only.length || only.includes(one))) {
    const {items, screen, lay, take, recipe, made: [, each]} = resultTrials[extra[trial] ?? trial]!;
    await run(`setblock ${at} ${screen === "table" ? "crafting_table" : "air"}`);
    await server.exec(`clear ${name}`);
    for (const [slot, [id, count]] of items.entries()) await run(`replaceitem entity ${name} slot.hotbar ${slot} ${id} ${count}`);
    if (trial === "limited") { await run("gamerule dolimitedcrafting true"); await server.exec(`recipe take ${name} *`); await run(`recipe give ${name} ${recipe}`); }
    await delay(400);
    const status: string[] = [], first = gridStart[screen], used = trial === "vanilla_id" ? "minecraft:iron_sword" : recipe;
    await client.open(screen);
    if (trial === "recipe_book") status.push(await client.auto(used, items.map(([id]) => `minecraft:${id}`), items.map((_, slot) => [slot, 1]), 5, each));
    else {
      for (const [slot, cell, laid] of lay) status.push(await client.move(slot, client.grid(first + cell), laid));
      const cells = lay.map(([, cell]) => first + cell);
      if (take === "throw") status.push(await client.craftAndDrop(used, cells, each));
      else if (take === "shift") {
        // A plain stack of the same item takes the result first, as a shift click does.
        const same = items.findIndex(([id]) => id === resultTrials[trial]!.made[0]);
        status.push(await client.craft(used, cells, same < 0 ? 5 : same, {times: lay[0]![2], result: each}));
      } else if (take) {
        status.push(await client.craft(used, cells, cursor, {result: each}));
        if (trial === "cursor_waits") { await delay(1000); waiting[trial] = await held(); }
        if (trial !== "close_with_cursor") status.push(await client.move(cursor, 5, each));
      } else for (const [slot, cell, laid] of lay) status.push(await client.move(client.grid(first + cell), slot, laid));
    }
    await client.close();
    // BDS keeps the stack on the cursor when the client only closes the screen.
    if (trial === "close_with_cursor") { await delay(500); await client.open(screen); status.push(await client.move(cursor, 5, each)); await client.close(); }
    if (take === "throw") { await delay(2500); await run(`tp @e[type=item] ${name}`); await delay(1000); }
    await delay(400);
    assert.deepEqual(status.filter(one => one !== "ok"), [], `${trial}: ${status}`);
    const {crafted: total = 0, ...now} = await held();
    results[trial] = {...now, ...(total > crafted && {crafted: total - crafted})};
    crafted = total;
    console.log(trial, JSON.stringify(results[trial]), waiting[trial] ? `on the cursor: ${JSON.stringify(waiting[trial])}` : "");
    if (trial === "limited") await run("gamerule dolimitedcrafting false");
    await server.exec("kill @e[type=item]");
  }
  assert.deepEqual(server.log.filter(line => /Experiment\(s\) active|\[je2be\] result of recipe|tick stopped/.test(line)), []);
  if (!only.length) writeFileSync(new URL("./results.components.json", import.meta.url), "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  assert.deepEqual(results, Object.fromEntries(Object.keys(results).map(trial => [trial, java[extra[trial] ?? trial]])));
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
