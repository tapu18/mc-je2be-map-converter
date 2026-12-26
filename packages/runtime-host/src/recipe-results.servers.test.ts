import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MappingLookup, type MappingTables } from "@je2be/core";
import { BedrockServer, JavaClient, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { jsonLines, layFloorSource } from "../../bridge/src/poc-kit.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { resultDatapack, resultNames, resultTrials } from "../../bridge/src/scenario/runtime-host/recipe-results.ts";

const player = "CraftProbe";
const golden = new URL("./recipe-results.java.json", import.meta.url);
const tables: MappingTables = JSON.parse(readFileSync(paths.mappings, "utf8"));
type Results = Record<string, Record<string, number>>;

async function recordJava(): Promise<{results: Results; converted: ReturnType<typeof collectDatapacks>}> {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(resultDatapack, undefined, JavaServer.start);
  let client: JavaClient | undefined;
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 0 79 0 20 79 20 stone");
    for (const name of resultNames) await run(`scoreboard objectives add ${name} dummy`);
    await run("whitelist off");
    client = await JavaClient.join(java.port, player);
    await run(`gamemode survival ${player}`);
    await loadScenarioDatapack(java, resultDatapack, []);
    const results: Results = {};
    for (const [name, {items, screen, lay, take}] of Object.entries(resultTrials)) {
      await run(`clear ${player}`);
      await run("kill @e[type=item]");
      await run(`tp ${player} 8.5 80 8.5`);
      for (const [slot, [id, count]] of items.entries()) await run(`item replace entity ${player} hotbar.${slot} with ${id} ${count}`);
      await run("setblock 8 80 10 crafting_table");
      await java.waitGameTicks(5);
      await run(`scoreboard players set ${player} crafted 0`);
      if (screen === "table") await client.openBlock([8, 80, 10]);
      const [first, hotbar] = screen === "table" ? [1, 37] : [1, 36];
      for (const [slot, cell, count] of lay) {
        client.click(hotbar + slot);
        for (let i = 0; i < count; i++) client.click(first + cell, "right");
        client.click(hotbar + slot);
      }
      await java.waitGameTicks(2);
      if (typeof take === "string") client.click(0, take);
      else if (take) { client.click(0); client.click(hotbar + 5); }
      await java.waitGameTicks(3);
      if (screen === "table") client.closeScreen();
      if (take === "throw") { await java.waitGameTicks(45); await run(`tp @e[type=item] ${player}`); await java.waitGameTicks(10); }
      await java.waitGameTicks(3);
      const scores = (await java.dump({scores: true})).scores!;
      results[name] = Object.fromEntries(resultNames.flatMap(objective => {
        const score = scores.find(o => o.objective === objective)?.scores.find(s => s.participant === player)?.score;
        return score ? [[objective, score]] : [];
      }));
    }
    return {results, converted: collectDatapacks(java.worldDirectory, {mappings: new MappingLookup(tables), blocksJson: paths.blocksReport})};
  } finally {
    client?.leave();
    await java.stop();
  }
}

it("gives crafted items the components of the recipe, as Java does (#1640)", async () => {
  const {results, converted} = await recordJava();
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  expect(results).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  expect(converted.recipes?.known).toEqual(Object.fromEntries(Object.keys(resultDatapack.recipes!).map(id => [id, true])));

  // As in recipe-crafted.servers.test.ts, a script makes the changes that a client's crafts were seen to make. The cursor
  // and the 2x2 grid are only in that client's run (poc/recipe-crafted/results-client.ts).
  const trials = Object.entries(resultTrials).filter(([, {screen}]) => screen === "table").map(([name, trial]) => ({name, ...trial}));
  const dir = mkdtempSync(join(paths.servers, "recipe-results-"));
  try {
    writeInitPack(dir, {objectives: resultNames.map(objective => ({objective, scores: []})), items: tables.items, nativeCommands: converted.nativeCommands,
      datapacks: {schemaVersion: 1, packs: converted.packs}, recipes: converted.recipes!});
    const pack = join(dir, "behavior_packs", "je2be_init"), manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
${layFloorSource}
const names = ${JSON.stringify(resultNames)};
let started = false, count = 0;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:results" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld"), start = {x: 8.5, y: 80, z: 8.5}, table = {x: 8, y: 80, z: 10};
    while (!session || !dim.isChunkLoaded(start)) await system.waitTicks(1);
    await layFloor(dim, "fill 0 79 0 20 79 20 stone");
    dim.setBlockType(table, "minecraft:crafting_table");
    for (const {name, items, lay, take, made: [id, each]} of ${JSON.stringify(trials)}) {
      const p = spawnSimulatedPlayer({...start, dimension: dim}, "${player}" + count++, GameMode.Survival);
      try {
        await system.waitTicks(3);
        const inventory = p.getComponent("minecraft:inventory").container;
        items.forEach(([id, n], slot) => inventory.setItem(slot, new ItemStack("minecraft:" + id, n)));
        await system.waitTicks(5);
        p.selectedSlotIndex = 8;
        p.interactWithBlock(table);
        await system.waitTicks(3);
        const add = (slot, id, n) => {
          const amount = (inventory.getItem(slot)?.amount ?? 0) + n;
          inventory.setItem(slot, amount ? new ItemStack("minecraft:" + id, amount) : undefined);
        };
        for (const [slot, , n] of lay) { add(slot, items[slot][0], -n); await system.waitTicks(1); }
        // A shift click fills up an equal stack first.
        const held = items.findIndex(([item]) => item === id);
        if (take === "throw") { add(8, id, each); p.dropSelectedItem(); }
        else if (take) add(held < 0 ? 5 : held, id, each * (take === "shift" ? lay[0][2] : take));
        else for (const [slot, , n] of lay) add(slot, items[slot][0], n);
        await system.waitTicks(5);
        if (take === "throw") {
          await system.waitTicks(45);
          for (const e of dim.getEntities({type: "minecraft:item"})) e.teleport(p.location);
          await system.waitTicks(20);
        }
        console.warn("RESULT_TRIAL " + JSON.stringify({name, names: Array.from({length: inventory.size}, (_, slot) => inventory.getItem(slot)?.nameTag).filter(Boolean), held: Object.fromEntries(names.flatMap(n => { const score = session.state.scores.get(p.name, n); return score ? [[n, score]] : []; }))}));
      } finally { p.disconnect(); await system.waitTicks(2); }
      for (const e of dim.getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
    }
    console.warn("RESULT_DONE");
  } catch (e) { console.warn("RESULT_DONE ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 craft_probe");
      bds.console("scriptevent probe:results run");
      expect(await bds.waitForLog(l => l.includes("RESULT_DONE"), 60_000, "crafting comparison")).not.toContain("ERROR");
      expect(bds.log.filter(l => /\[je2be\] (?:result of recipe|advancement event|tick stopped)|\[Recipes\]/.test(l))).toEqual([]);
      const seen = jsonLines<{name: string; names: string[]; held: Record<string, number>}>(bds.log, "RESULT_TRIAL");
      expect(Object.fromEntries(seen.map(({name, held}) => [name, held]))).toEqual(Object.fromEntries(trials.map(({name}) => [name, results[name]])));
      expect(Object.fromEntries(seen.map(({name, names}) => [name, names]))).toEqual(Object.fromEntries(trials.map(({name, recipe, take}) => [name, recipe === "probe:tool" && take ? ["Probe"] : []])));
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 180_000);
