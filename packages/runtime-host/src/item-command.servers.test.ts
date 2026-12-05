import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources } from "@je2be/bridge";
import type { MappingTables } from "@je2be/core";
import { fixedJavaVersion, javaGrammarSources, loadRewriteContext, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { startScenarioJava, loadScenarioDatapack } from "../../bridge/src/scenario/datapack.ts";
import { compileRuntimeChain } from "../../converter/src/command-chains.ts";
import { RuntimeState } from "@je2be/core";
import { collectDatapacks } from "../../converter/src/datapacks.ts";

const player = "ItemProbe";
const chest = "10 80 8";
const key = 'iron_sword[custom_name={text:"Gate key"},lore=[{text:"Opens the gate"}],enchantments={sharpness:2},custom_data={key:7s,extra:1b}]';
const scoreNames = ["owns", "selected", "exact", "wrong", "query", "removed", "remains", "stack", "book", "copy", "dropped"] as const;
const stages = ["prepare", "consume"] as const;
const scenario = {functions: {
  "probe:prepare": [
    `give @s ${key}`,
    'give @s apple[custom_name={text:"Ration"},lore=[{text:"For the road"}]] 3',
    'give @s written_book[written_book_content={title:"Route",author:"Guide",pages:[{raw:"Turn left"}]}]',
    `item replace block ${chest} container.0 from entity @s weapon.mainhand`,
    `item replace block ${chest} container.3 with diamond 4`,
    `item replace entity @s inventory.1 from block ${chest} container.3`,
    `item replace entity @s hotbar.4 with ${key}`,
    'item replace entity @s hotbar.5 with iron_sword[custom_data={key:8s}]',
    'execute store result score owns probe run execute if items entity @s hotbar.* *[custom_data~{key:7s}]',
    'execute if entity @s[nbt={SelectedItem:{components:{"minecraft:custom_data":{key:7s}}}}] run scoreboard players set selected probe 1',
    `execute if items block ${chest} container.0 iron_sword[custom_data={key:7s,extra:1b}] run scoreboard players set exact probe 1`,
    `execute if items block ${chest} container.0 iron_sword[custom_data={key:7s}] run scoreboard players set wrong probe 1`,
    'execute store result score query probe run clear @s *[custom_data~{key:7s}] 0',
    'execute store result score stack probe run execute if items entity @s inventory.1 diamond[count~{min:3,max:5}]',
    'execute store result score book probe run execute if items entity @s hotbar.* written_book',
  ],
  "probe:consume": [
    'execute store result score removed probe run clear @s *[custom_data~{key:7s}] 1',
    'execute store result score remains probe run execute if items entity @s hotbar.* *[custom_data~{key:7s}]',
    `execute store result score copy probe run execute if items block ${chest} container.0 *[custom_data~{key:7s}]`,
    'execute store result score dropped probe run execute if entity @e[type=item,tag=probe_drop,nbt={Item:{components:{"minecraft:custom_data":{key:7s}}}}]',
  ],
}};

const unsupportedFunction = [
  'give @s diamond[unbreakable={}]',
  'item replace entity @s hotbar.2 with debug_stick',
  'execute unless items entity @s hotbar.1 *[custom_model_data~{}] run scoreboard players set wrong probe 2',
  'item replace entity @s hotbar.1 from entity @s hotbar.0 probe:missing_modifier',
];

it("matches Java give, item replace with/from, and custom_data selection and clearing in BDS", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const lookup = loadRewriteContext(resources, "snbt");
  const mappings = JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables;
  const java = await startScenarioJava(scenario, undefined, JavaServer.startCarpet);
  let converted: ReturnType<typeof collectDatapacks>;
  const observations: number[][] = [];
  try {
    await java.exec("fill 5 79 5 16 79 16 stone");
    await java.exec(`setblock ${chest} chest`);
    await java.exec("scoreboard objectives add probe dummy");
    for (const name of scoreNames) await java.exec(`scoreboard players set ${name} probe 0`);
    await java.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await loadScenarioDatapack(java, scenario, []);
    for (const stage of stages) {
      if (stage === "consume") {
        for (const value of [7, 8]) {
          await java.exec(`summon item 15 81 15 {Tags:["probe_drop"],PickupDelay:32767s,Item:{id:"minecraft:iron_sword",count:1,components:{"minecraft:custom_data":{key:${value}s}}}}`);
        }
      }
      await java.exec(`execute as ${player} run function probe:${stage}`);
      const scores = (await java.dump({scores: true})).scores!.find(o => o.objective === "probe")!;
      observations.push(scoreNames.map(name => scores.scores.find(score => score.participant === name)!.score));
      if (stage !== "prepare") continue;
      const item = await java.exec(`data get block ${chest} Items[{Slot:0b}]`);
      expect(item).toContain("Gate key");
      expect(item).toContain("Opens the gate");
      expect(item).toMatch(/sharpness"?\s*:\s*2/);
      const backpack = await java.exec(`data get entity ${player} Inventory`);
      expect(backpack).toContain("Ration");
      expect(backpack).toContain("For the road");
      expect(backpack).toContain("Turn left");
    }
    const load = () => collectDatapacks(java.worldDirectory, {mappings: lookup.mappings, blocksJson: resources.blocksJson});
    converted = load();
    expect(converted.report.diagnostics).toEqual([]);
    const chain = compileRuntimeChain(scenario.functions["probe:prepare"].slice(3, 8).map((command, i) => ({
      pos: [i, 80, 8], facing: "east", dimension: "minecraft:overworld", kind: i === 0 ? "impulse" : "chain",
      command: "execute as @p run " + command, auto: i > 0, conditional: false, trackOutput: false,
    })), lookup, fixedJavaVersion, "snbt", new RuntimeState(), new Map());
    expect(chain).toMatchObject({deferred: "nbt", chain: {deferred: true, blocks: expect.arrayContaining([{pos: [0, 80, 8], facing: "east",
      auto: false, conditional: false, command: expect.any(String)}])}});
    const probeFunction = join(java.worldDirectory, "datapacks/je2be-scenario/data/probe/function/unsupported.mcfunction");
    writeFileSync(probeFunction, unsupportedFunction.join("\n") + "\n");
    expect(load().report.diagnostics.map(d => d.reason)).toEqual([
      "item command unsupported", "item command unsupported", "item condition unsupported", "item command unsupported",
    ]);
  } finally { await java.stop(); }
  expect(observations).toEqual([[2, 1, 1, 0, 2, 0, 0, 4, 1, 0, 0], [2, 1, 1, 0, 2, 1, 1, 4, 1, 1, 1]]);

  const folder = mkdtempSync(join(paths.servers, "item-command-"));
  try {
    writeInitPack(folder, [{objective: "probe", scores: scoreNames.map(participant => ({participant, score: 0}))}], [],
      JSON.stringify({schemaVersion: 1, packs: converted.packs}), "[]", converted.nativeCommands, {}, mappings.items);
    const pack = join(folder, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), `
import { GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:items" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld");
    while (!session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
    dim.runCommand("fill 5 79 5 16 79 16 stone");
    dim.runCommand("setblock ${chest} chest");
    const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "${player}", GameMode.Survival);
    await system.waitTicks(1);
    const inv = p.getComponent("minecraft:inventory").container;
    const test = (condition, message) => { if (!condition) throw Error(message); };
    dim.runCommand("give ${player} stick 3");
    test(inv.getItem(0)?.amount === 3, "native give");
    dim.runCommand("replaceitem entity ${player} slot.hotbar 2 stick 4");
    test(inv.getItem(2)?.amount === 4, "native replaceitem");
    dim.runCommand("clear ${player} stick -1 0");
    test(inv.getItem(0)?.amount === 3 && inv.getItem(2)?.amount === 4, "native clear query");
    dim.runCommand("clear ${player} stick -1 4");
    test((inv.getItem(0)?.amount ?? 0) + (inv.getItem(2)?.amount ?? 0) === 3, "native bounded clear");
    inv.clearAll();
    let stackableRejected = false;
    try { new ItemStack("minecraft:apple").setDynamicProperty("probe", "x"); }
    catch { stackableRejected = true; }
    test(stackableRejected, "stackable custom data possible");

    const run = stage => {
      const id = "probe:" + stage;
      const result = session.execute({
        source: "function " + id,
        context: [],
        command: {name: "function", nodes: [{kind: "argument", name: "name", start: 9, end: 9 + id.length,
          value: {kind: "resource", id, tag: false}}]},
      }, {executor: p.id, dimension: "minecraft:overworld", position: [8.5, 80, 8.5], rotation: [0, 0], anchor: "feet"});
      test(result.status === "executed" && (result.core.success || result.core.error === "no result"), JSON.stringify(result));
    };
    const snap = () => ${JSON.stringify(scoreNames)}.map(name => session.state.scores.get(name, "probe"));
    run("prepare");
    const storage = dim.getBlock({x: 10, y: 80, z: 8}).getComponent("minecraft:inventory").container;
    const key = storage.getItem(0);
    test(key?.nameTag === "Gate key", "key name: " + key?.nameTag);
    test(key.getLore()[0] === "Opens the gate", "key lore");
    test(key.getComponent("minecraft:enchantable").getEnchantment("sharpness")?.level === 2, "key enchantment");
    const ration = inv.getItem(1);
    test(ration?.amount === 3 && ration.nameTag === "Ration" && ration.getLore()[0] === "For the road", "ration");
    const bookStack = inv.getItem(2);
    const book = bookStack?.getComponent("minecraft:book");
    test(book?.isSigned && book.title === "Route" && book.author === "Guide" && book.getPageContent(0) === "Turn left", "book contents");
    const before = snap();
    for (const drop of [key, inv.getItem(5)]) dim.spawnItem(drop, {x: 15.5, y: 81, z: 15.5}).addTag("probe_drop");
    run("consume");
    test(inv.getItem(0) === undefined && inv.getItem(4)?.typeId === "minecraft:iron_sword" && inv.getItem(5)?.typeId === "minecraft:iron_sword", "bounded removal leaves the other keys");
    console.warn("ITEM_RESULT " + JSON.stringify([before, snap()]));
  } catch (error) { console.warn("ITEM_ERROR " + error + error.stack); }
});
`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 item_probe");
      bds.console("scriptevent probe:items run");
      const line = await bds.waitForLog(l => /ITEM_(RESULT|ERROR)/.test(l), 30_000, "item command result");
      expect(line).not.toContain("ITEM_ERROR");
      expect(JSON.parse(line.split("ITEM_RESULT ")[1]!)).toEqual(observations);
    } finally { await bds.stop(); }
  } finally { rmSync(folder, {recursive: true, force: true}); }
}, 150_000);
