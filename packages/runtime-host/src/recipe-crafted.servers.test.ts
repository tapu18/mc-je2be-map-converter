import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { MappingLookup, type MappingTables } from "@je2be/core";
import { BedrockServer, JavaClient, JavaServer, paths } from "@je2be/bridge";
import { writeInitPack, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { jsonLines, layFloorSource } from "../../bridge/src/poc-kit.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { craftDatapack, craftNames, craftResult, craftTrials, undetectedCrafts } from "../../bridge/src/scenario/runtime-host/recipe-crafted.ts";

const player = "CraftProbe";
const golden = new URL("./recipe-crafted.java.json", import.meta.url);
const tables: MappingTables = JSON.parse(readFileSync(paths.mappings, "utf8"));
type Results = Record<string, Record<string, number>>;

/** A real client's clicks: Carpet's player has no screens. */
async function recordJava(): Promise<{results: Results; converted: ReturnType<typeof collectDatapacks>}> {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const java = await startScenarioJava(craftDatapack, undefined, JavaServer.start);
  let client: JavaClient | undefined;
  try {
    const run = (command: string) => java.exec(command);
    await run("fill 0 79 0 20 79 20 stone");
    for (const name of craftNames) await run(`scoreboard objectives add ${name} dummy`);
    await run("whitelist off");
    client = await JavaClient.join(java.port, player);
    await run(`gamemode survival ${player}`);
    await loadScenarioDatapack(java, craftDatapack, []);
    const results: Results = {};
    for (const [name, {items, screen, lay, take, instead}] of Object.entries(craftTrials)) {
      await run(`clear ${player}`);
      await run("kill @e[type=item]");
      await run(`tp ${player} 8.5 80 8.5`);
      await run("fill 7 80 10 9 81 10 air");
      for (const [slot, [id, count]] of items.entries()) await run(`item replace entity ${player} hotbar.${slot} with ${id} ${count}`);
      if (screen === "table") await run("setblock 8 80 10 crafting_table");
      await java.waitGameTicks(5);
      for (const objective of craftNames) await run(`scoreboard players set ${player} ${objective} 0`);
      if (screen === "table") await client.openBlock([8, 80, 10]);
      const [first, hotbar] = screen === "table" ? [1, 37] : [1, 36];
      for (const [slot, cell, count] of lay) {
        client.click(hotbar + slot);
        for (let i = 0; i < count; i++) client.click(first + cell, "right");
        client.click(hotbar + slot);
      }
      await java.waitGameTicks(2);
      if (typeof take === "string") client.click(0, take);
      else for (let i = 0; i < (take ?? 0); i++) client.click(0);
      if (typeof take === "number") client.click(hotbar + 5);
      if (instead === "give") await run(`give ${player} stick 4`);
      if (instead === "pickup") await run(`execute at ${player} run summon item ~ ~ ~ {Item:{id:"minecraft:stick",count:4}}`);
      if (instead === "crafter") {
        await run('setblock 8 80 10 crafter[orientation=north_up]{Items:[{Slot:0b,id:"minecraft:oak_planks",count:1},{Slot:3b,id:"minecraft:oak_planks",count:1}]}');
        await run("setblock 8 81 10 redstone_block");
        await java.waitGameTicks(20);
        await run(`tp @e[type=item] ${player}`);
      }
      if (instead === "furnace") {
        await run('setblock 8 80 10 furnace{Items:[{Slot:2b,id:"minecraft:stone",count:1}],RecipesUsed:{"minecraft:stone":1}}');
        await client.openBlock([8, 80, 10]);
        client.click(2, "shift");
      }
      await java.waitGameTicks(instead === "pickup" || instead === "crafter" ? 60 : 3);
      if (screen === "table" || instead === "furnace") client.closeScreen();
      await java.waitGameTicks(3);
      const scores = (await java.dump({scores: true})).scores!;
      results[name] = Object.fromEntries(craftNames.flatMap(objective => {
        const score = scores.find(o => o.objective === objective)?.scores.find(s => s.participant === player)?.score;
        return score ? [[objective, score]] : [];
      }));
      if (process.env.JE2BE_RECORD === "1") console.log(name, JSON.stringify(results[name]), await run(`data get entity ${player} Inventory`));
    }
    return {results, converted: collectDatapacks(java.worldDirectory, {mappings: new MappingLookup(tables), blocksJson: paths.blocksReport})};
  } finally {
    client?.leave();
    await java.stop();
  }
}

it("counts the crafts that Java counts when the changes of a crafting screen are replayed in BDS (#1633)", async () => {
  const {results, converted} = await recordJava();
  if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, "{\n" + Object.entries(results).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n") + "\n}\n");
  expect(results).toEqual(JSON.parse(readFileSync(golden, "utf8")));
  expect(converted.report.diagnostics.filter(d => d.reason.startsWith("advancement trigger")).map(d => d.error).sort()).toEqual([
    "test: recipe minecraft:stone: only shaped and shapeless crafting is detected, not minecraft:smelting",
    "test: unsupported ingredient count", "test: unsupported trigger minecraft:crafter_recipe_crafted",
  ]);

  // A simulated player opens the table but cannot use its grid: a script makes the changes that a client's crafts were
  // seen to make (poc/recipe-crafted). The 2x2 grid, the cursor and the recipe book are only in that client's run.
  const trials = Object.entries(craftTrials).filter(([, {instead}]) => !instead || instead === "give" || instead === "pickup")
    .map(([name, trial]) => ({name, ...trial, result: craftResult(name)}));
  const dir = mkdtempSync(join(paths.servers, "recipe-crafted-"));
  try {
    writeInitPack(dir, {objectives: craftNames.map(objective => ({objective, scores: []})), datapacks: {schemaVersion: 1, packs: converted.packs}, items: tables.items});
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
const names = ${JSON.stringify(craftNames)};
let started = false, count = 0, opened = [];
world.afterEvents.blockContainerOpened.subscribe(({block, openSource}) => opened.push([block.typeId, openSource.entity?.typeId]));
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:crafts" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld"), start = {x: 8.5, y: 80, z: 8.5}, table = {x: 8, y: 80, z: 10};
    while (!session || !dim.isChunkLoaded(start)) await system.waitTicks(1);
    await layFloor(dim, "fill 0 79 0 20 79 20 stone");
    dim.setBlockType(table, "minecraft:crafting_table");
    for (const {name, items, lay, take, instead, result: [, made, each]} of ${JSON.stringify(trials)}) {
      // A new player per trial starts without scores.
      const p = spawnSimulatedPlayer({...start, dimension: dim}, "${player}" + count++, GameMode.Survival);
      try {
        await system.waitTicks(3);
        const inventory = p.getComponent("minecraft:inventory").container;
        items.forEach(([id, n], slot) => inventory.setItem(slot, new ItemStack("minecraft:" + id, n)));
        await system.waitTicks(5);
        opened = [];
        p.selectedSlotIndex = 8;
        p.interactWithBlock(table);
        await system.waitTicks(3);
        const add = (slot, id, n) => {
          const amount = (inventory.getItem(slot)?.amount ?? 0) + n;
          inventory.setItem(slot, amount ? new ItemStack("minecraft:" + id, amount) : undefined);
        };
        for (const [slot, , n] of lay) { add(slot, items[slot][0], -n); await system.waitTicks(1); }
        const crafts = take === "shift" ? lay[0][2] : take === "throw" ? 1 : take ?? 0;
        if (take === "shift") add(5, made, each * crafts);
        else for (let i = 0; i < crafts; i++) { add(5, made, each); await system.waitTicks(1); }
        if (!take) for (const [slot, , n] of lay) add(slot, items[slot][0], n);
        if (instead === "give") p.runCommand("give @s stick 4");
        if (instead === "pickup") dim.spawnItem(new ItemStack("minecraft:stick", 4), p.location);
        await system.waitTicks(instead === "pickup" ? 40 : 3);
        console.warn("CRAFT_TRIAL " + JSON.stringify({name, opened, sticks: inventory.getItem(1)?.amount ?? 0,
          met: Object.fromEntries(names.flatMap(n => { const score = session.state.scores.get(p.name, n); return score ? [[n, score]] : []; }))}));
      } finally { p.disconnect(); await system.waitTicks(2); }
      for (const e of dim.getEntities({excludeTypes: ["minecraft:player"]})) e.remove();
    }
    console.warn("CRAFT_DONE");
  } catch (e) { console.warn("CRAFT_DONE ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 craft_probe");
      bds.console("scriptevent probe:crafts run");
      expect(await bds.waitForLog(l => l.includes("CRAFT_DONE"), 60_000, "crafting comparison")).not.toContain("ERROR");
      expect(bds.log.filter(l => l.includes("advancement event"))).toEqual([]);
      const seen = jsonLines<{name: string; opened: string[][]; sticks: number; met: Record<string, number>}>(bds.log, "CRAFT_TRIAL");
      expect(seen.map(({name, opened}) => [name, opened])).toEqual(trials.map(({name}) => [name, [["minecraft:crafting_table", "minecraft:player"]]]));
      expect(seen.filter(({name}) => name === "give" || name === "pickup").map(({sticks}) => sticks)).toEqual([4, 4]);
      expect(Object.fromEntries(seen.map(({name, met}) => [name, met]))).toEqual(Object.fromEntries(trials.map(({name}) =>
        [name, Object.fromEntries(Object.entries(results[name]!).filter(([objective]) => !undetectedCrafts.includes(objective)))])));
    } finally { await bds.stop(); }
  } finally { rmSync(dir, {recursive: true, force: true}); }
}, 180_000);
