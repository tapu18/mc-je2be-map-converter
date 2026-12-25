import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { child, parseJsonText, parseSnbt, type MappingTables, type NbtCompound, type NbtTag } from "@je2be/core";
import { fixedJavaVersion, javaGrammarSources, loadRewriteContext, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { loadScenarios } from "../../bridge/src/scenario/load.ts";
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
  'give @s diamond[!damage]',
  'item replace entity @s hotbar.2 with debug_stick',
  'execute unless items entity @s hotbar.1 *[custom_model_data~{}] run scoreboard players set wrong probe 2',
  'item replace entity @s hotbar.1 from entity @s hotbar.0 probe:missing_modifier',
];

/** Run a script beside the converted packs' runtime and return the JSON it logs after ITEM_RESULT. */
async function runInBedrock(converted: ReturnType<typeof collectDatapacks>, items: MappingTables["items"], script: string): Promise<unknown> {
  const folder = mkdtempSync(join(paths.servers, "item-command-"));
  try {
    writeInitPack(folder, {objectives: [{objective: "probe", scores: scoreNames.map(participant => ({participant, score: 0}))}],
      datapacks: {schemaVersion: 1, packs: converted.packs}, nativeCommands: converted.nativeCommands, items});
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
${layFloorSource}
const test = (condition, message) => { if (!condition) throw Error(message); };
const runFunction = (p, id) => {
  const result = session.execute({
    source: "function " + id,
    context: [],
    command: {name: "function", nodes: [{kind: "argument", name: "name", start: 9, end: 9 + id.length,
      value: {kind: "resource", id, tag: false}}]},
  }, {executor: p.id, dimension: "minecraft:overworld", position: [8.5, 80, 8.5], rotation: [0, 0], anchor: "feet"});
  test(result.status === "executed" && (result.core.success || result.core.error === "no result"), JSON.stringify(result));
};
${script}`);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: false});
    try {
      await bds.exec("tickingarea add 0 79 0 31 81 31 item_probe");
      bds.console("scriptevent probe:items run");
      const line = await bds.waitForLog(l => /ITEM_(RESULT|ERROR)/.test(l), 60_000, "item command result");
      expect(line).not.toContain("ITEM_ERROR");
      return JSON.parse(line.split("ITEM_RESULT ")[1]!);
    } finally { await bds.stop(); }
  } finally { rmSync(folder, {recursive: true, force: true}); }
}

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

  expect(await runInBedrock(converted, mappings.items, `
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:items" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld");
    while (!session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
    await layFloor(dim, "fill 5 79 5 16 79 16 stone");
    dim.runCommand("setblock ${chest} chest");
    const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "${player}", GameMode.Survival);
    await system.waitTicks(1);
    const inv = p.getComponent("minecraft:inventory").container;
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

    const run = stage => runFunction(p, "probe:" + stage);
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
`)).toEqual(observations);
}, 150_000);

it("matches Java 26.3 clear macros with string and numeric custom_data values in BDS (#1027)", async () => {
  const macros = {functions: {
    "probe:macro_clear": [
      'item replace entity @s hotbar.0 with iron_sword[custom_data={id:"gold key",extra:1b}]',
      'item replace entity @s hotbar.1 with iron_sword[custom_data={id:"gold key"}]',
      'item replace entity @s hotbar.2 with iron_sword[custom_data={id:"silver key"}]',
      'item replace entity @s hotbar.3 with iron_axe[custom_data={id:"gold key"}]',
      'item replace entity @s hotbar.4 with iron_sword[custom_data={room:7}]',
      'item replace entity @s hotbar.5 with iron_sword[custom_data={room:7}]',
      'item replace entity @s hotbar.6 with iron_sword[custom_data={room:"7"}]',
      'function probe:clear_id {id:"gold key"}',
      'function probe:clear_room {room:7}',
      'execute store result score remains probe run clear @s iron_sword[custom_data~{room:7}] 0',
    ],
    "probe:clear_id": [
      '$execute store result score query probe run clear @s iron_sword[custom_data~{id:"$(id)"}] 0',
      '$execute store result score exact probe run clear @s iron_sword[custom_data~{id:"$(id)"}]',
    ],
    "probe:clear_room": [
      '$execute store result score removed probe run clear @s minecraft:iron_sword[minecraft:custom_data~{room:$(room)}] 1',
    ],
  }};
  const names = ["query", "exact", "removed", "remains"];
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const {mappings} = loadRewriteContext(resources, "snbt");
  const items = (JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables).items;
  const java = await startScenarioJava(macros, undefined, JavaServer.startCarpet);
  let converted: ReturnType<typeof collectDatapacks>;
  let expected: number[];
  try {
    await java.exec("fill 5 79 5 16 79 16 stone");
    await java.exec("scoreboard objectives add probe dummy");
    await java.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await loadScenarioDatapack(java, macros, []);
    await java.exec(`execute as ${player} run function probe:macro_clear`);
    const scores = (await java.dump({scores: true})).scores!.find(o => o.objective === "probe")!.scores;
    expected = names.map(name => scores.find(score => score.participant === name)!.score);
    expect(expected).toEqual([2, 2, 1, 1]);
    converted = collectDatapacks(java.worldDirectory, {mappings, blocksJson: resources.blocksJson});
    expect(converted.report.diagnostics).toEqual([]);
  } finally { await java.stop(); }

  expect(await runInBedrock(converted, items, `
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:items") return;
  try {
    const dim = world.getDimension("overworld");
    while (!session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
    await layFloor(dim, "fill 5 79 5 16 79 16 stone");
    const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "${player}", GameMode.Survival);
    await system.waitTicks(1);
    runFunction(p, "probe:macro_clear");
    const inv = p.getComponent("minecraft:inventory").container;
    test(!inv.getItem(0) && !inv.getItem(1) && inv.getItem(2) && inv.getItem(3) && inv.getItem(6), "clear preserves non-matching stacks");
    console.warn("ITEM_RESULT " + JSON.stringify(${JSON.stringify(names)}.map(name => session.state.scores.get(name, "probe"))));
  } catch (error) { console.warn("ITEM_ERROR " + error + error.stack); }
});
`)).toEqual(expected);
}, 150_000);

const gear = {functions: {"probe:gear": [
  'item replace entity @s hotbar.0 with iron_pickaxe[can_break=[{blocks:["glass"]}],unbreakable={},damage=5,custom_name={text:"Cutter",color:"red"},lore=["Cuts glass"],custom_data={cutter:1b}]',
  "item replace entity @s hotbar.1 with iron_pickaxe[can_break={blocks:\"glass\"},damage=5]",
  'item replace entity @s hotbar.2 with gold_block[can_place_on={blocks:["stone"]},item_name={text:"Plate"}] 2',
]}};
const gearPositions = {front: [8, 80, 10], floor: [8, 79, 10]} as const;

it("breaks and places blocks in adventure mode as can_break, can_place_on and unbreakable allow in Java and BDS (#895)", async () => {
  await setupJavaGrammar(javaGrammarSources().find(s => s.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const lookup = loadRewriteContext(resources, "snbt");
  const mappings = JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables;
  const java = await startScenarioJava(gear, undefined, JavaServer.startCarpet);
  let converted: ReturnType<typeof collectDatapacks>;
  const observed: unknown[] = [];
  const front = gearPositions.front.join(" "), floor = gearPositions.floor.join(" ");
  try {
    const block = async (id: string) => /Test passed/.test(await java.exec(`execute if block ${front} ${id}`));
    const damage = async () => Number(/(\d+)\s*$/.exec(await java.exec(`data get entity ${player} SelectedItem.components."minecraft:damage"`))![1]);
    await java.exec("fill 5 79 5 16 79 16 stone");
    await java.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await loadScenarioDatapack(java, gear, []);
    await java.exec(`execute as ${player} run function probe:gear`);
    await java.exec(`gamemode adventure ${player}`);
    await java.exec("tick unfreeze");
    for (const [slot, target] of [[1, "glass"], [1, "dirt"], [2, "glass"]] as const) {
      await java.exec(`setblock ${front} ${target}`);
      await java.exec(`player ${player} hotbar ${slot}`);
      await java.exec(`player ${player} look at 8.5 80.5 10.5`);
      await java.exec(`player ${player} attack continuous`);
      // 80 game ticks as the BDS probe's 60 and more; a wait in real time passes fewer ticks on a loaded runner (#1039).
      await java.waitGameTicks(80);
      await java.exec(`player ${player} stop`);
      observed.push([!await block(target), await damage()]);
    }
    await java.exec(`player ${player} hotbar 3`);
    for (const ground of ["stone", "dirt"]) {
      await java.exec(`setblock ${front} air`);
      await java.exec(`setblock ${floor} ${ground}`);
      await java.rightClickFakePlayer(player, [8.5, 80, 10.5]);
      await java.waitGameTicks(10);
      observed.push(await block("gold_block"));
    }
    converted = collectDatapacks(java.worldDirectory, {mappings: lookup.mappings, blocksJson: resources.blocksJson});
    expect(converted.report.diagnostics).toEqual([]);
  } finally { await java.stop(); }
  expect(observed).toEqual([[true, 5], [false, 5], [true, 6], true, false]);

  expect(await runInBedrock(converted, mappings.items, `
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:items" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld");
    while (!session || !dim.isChunkLoaded({x: 8, y: 80, z: 8})) await system.waitTicks(1);
    await layFloor(dim, "fill 5 79 5 16 79 16 stone");
    const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "${player}", GameMode.Survival);
    await system.waitTicks(5);
    runFunction(p, "probe:gear");
    dim.runCommand("gamemode adventure ${player}");
    const inv = p.getComponent("minecraft:inventory").container;
    const cutter = inv.getItem(0);
    test(cutter.nameTag === "§cCutter" && cutter.getLore()[0] === "Cuts glass", "name and lore: " + cutter.nameTag);
    test(inv.getItem(2).nameTag === "Plate" && inv.getItem(2).amount === 2, "item_name of a stackable item");
    const front = {x: 8, y: 80, z: 10}, observed = [];
    for (const [slot, target] of [[0, "glass"], [0, "dirt"], [1, "glass"]]) {
      dim.runCommand("setblock ${front} " + target);
      p.selectedSlotIndex = slot;
      await system.waitTicks(5);
      p.breakBlock(front, 1);
      // A fixed window: the dirt trial shows that the block stays, which no condition can end early.
      await system.waitTicks(60);
      p.stopBreakingBlock();
      const tool = inv.getItem(slot), durability = tool.getComponent("minecraft:durability");
      observed.push([dim.getBlock(front).typeId !== "minecraft:" + target, durability.damage]);
    }
    for (const ground of ["stone", "dirt"]) {
      dim.runCommand("setblock ${front} air");
      dim.runCommand("setblock ${floor} " + ground);
      p.useItemInSlotOnBlock(2, {x: 8, y: 79, z: 10}, "Up");
      await system.waitTicks(5);
      observed.push(dim.getBlock(front).typeId === "minecraft:gold_block");
    }
    console.warn("ITEM_RESULT " + JSON.stringify(observed));
  } catch (error) { console.warn("ITEM_ERROR " + error + error.stack); }
});
`)).toEqual(observed);
}, 180_000);

const lootModifierScenario = loadScenarios().find(entry => entry.id === "datapack/loot")!;
const legacyLoot = {
  "probe:book_pages": {pools: [{rolls: 1, entries: [{
    type: "minecraft:item", name: "minecraft:written_book", functions: [
      {function: "minecraft:set_nbt", tag: '{pages:[\'"Start"\',\'"Turn left"\',\'"End"\']}'},
      {function: "minecraft:set_nbt", tag: '{title:"Route",author:"Guide",resolved:1b}'},
    ],
  }]}]},
  "probe:gear_modifiers": {pools: [{rolls: 1, entries: [{
    type: "minecraft:item", name: "minecraft:iron_sword", functions: [{
      function: "minecraft:set_nbt",
      tag: '{Damage:125,Enchantments:[{id:"minecraft:sharpness",lvl:3s}],display:{Name:\'"Key"\',Lore:[\'"Opens the gate"\']}}',
    }],
  }]}]},
};
const lootField = (tag: NbtTag | undefined, ...path: string[]) => path.reduce(child, tag);
const lootProbe = "10 -59 8";
const textValue = (tag: NbtTag | undefined): string => {
  if (tag?.type === "string") return tag.value;
  if (tag?.type === "compound") return textValue(tag.value.get("raw") ?? tag.value.get("text"));
  throw Error("Expected literal text in the loot fixture");
};
const jsonTextValue = (tag: NbtTag | undefined) => textValue(parseJsonText(textValue(tag)));

it.each(["26.3", "1.20.4"])("matches Java %s loot book pages and item components in BDS (#1012)", async version => {
  const legacy = version === "1.20.4";
  const grammar = await setupJavaGrammar(javaGrammarSources().find(source => source.version === version)!);
  const versionOptions = {runtime: {java: grammar.java, serverDirectory: grammar.serverDirectory}, packFormat: grammar.packFormat,
    packMinor: grammar.packMinor, functionDirectory: grammar.source.functionDirectory};
  const ids = ["probe:book_pages", "probe:gear_modifiers", ...(legacy ? [] : ["probe:enchanted_book"])];
  const tables = legacy ? legacyLoot : lootModifierScenario.datapack!.lootTables!;
  const pack = {
    functions: {"probe:apply": ids.map((id, slot) => `loot replace block ${lootProbe} container.${slot} loot ${id}`)},
    lootTables: Object.fromEntries(ids.map(id => [id, tables[id as keyof typeof tables]])),
  };
  const resources = await rewriteResources();
  const lookup = loadRewriteContext(resources, "snbt");
  const mappings = JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables;
  const java = await startScenarioJava(pack, versionOptions);
  let converted: ReturnType<typeof collectDatapacks>;
  let observed: unknown;
  try {
    await java.exec(`setblock ${lootProbe} chest`);
    await loadScenarioDatapack(java, pack, [], versionOptions);
    await java.exec("function probe:apply");
    const item = async (slot: number) => {
      const result = await java.exec(`data get block ${lootProbe} Items[{Slot:${slot}b}]`);
      return parseSnbt(result.slice(result.indexOf("{"))) as NbtCompound;
    };
    const bookItem = await item(0);
    const content = (legacy ? lootField(bookItem, "tag") : lootField(bookItem, "components", "minecraft:written_book_content")) as NbtCompound;
    const pages = content.value.get("pages");
    if (pages?.type !== "list") throw Error("Expected pages in Java loot");
    const gear = await item(1);
    const tag = lootField(gear, "tag"), enchantments = tag && lootField(tag, "Enchantments");
    const legacySharpness = enchantments?.type === "list" ? lootField(enchantments.value[0]!, "lvl")?.value : undefined;
    const lore = tag && lootField(tag, "display", "Lore");
    observed = {
      book: [textValue(content.value.get("title")), textValue(content.value.get("author")), pages.value.map(legacy ? jsonTextValue : textValue)],
      damage: (legacy && tag ? lootField(tag, "Damage") : lootField(gear, "components", "minecraft:damage"))?.value,
      sharpness: legacy ? legacySharpness : lootField(gear, "components", "minecraft:enchantments", "minecraft:sharpness")?.value,
      ...(legacy && tag && lore?.type === "list" ? {name: jsonTextValue(lootField(tag, "display", "Name")), lore: lore.value.map(jsonTextValue)}
        : {bookEnchantment: lootField(await item(2), "components", "minecraft:stored_enchantments", "minecraft:sharpness")?.value}),
    };
    converted = collectDatapacks(java.worldDirectory, {mappings: lookup.mappings, blocksJson: resources.blocksJson});
    expect(converted.report.diagnostics.filter(diagnostic => diagnostic.reason !== "item appearance approximated")).toEqual([]);
  } finally { await java.stop(); }

  expect(await runInBedrock(converted, mappings.items, `
let started = false;
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
  if (id !== "probe:items" || started) return;
  started = true;
  try {
    const dim = world.getDimension("overworld");
    const pos = {x: 10, y: -59, z: 8};
    while (!session || !dim.isChunkLoaded(pos)) await system.waitTicks(1);
    dim.runCommand("setblock ${lootProbe} chest");
    runFunction({}, "probe:apply");
    const inv = dim.getBlock(pos).getComponent("minecraft:inventory").container;
    const bookStack = inv.getItem(0);
    const book = bookStack?.getComponent("minecraft:book");
    test(book?.isSigned, "signed book");
    const gear = inv.getItem(1);
    const sharpness = item => item?.getComponent("minecraft:enchantable")?.getEnchantment("sharpness")?.level;
    const enchantedBook = inv.getItem(2);
    const observed = {
      book: [book.title, book.author, book.contents],
      damage: gear?.getComponent("minecraft:durability")?.damage,
      sharpness: sharpness(gear),
      ...(${legacy} ? {name: gear?.nameTag, lore: gear?.getLore()} : {bookEnchantment: sharpness(enchantedBook)}),
    };
    console.warn("ITEM_RESULT " + JSON.stringify(observed));
  } catch (error) { console.warn("ITEM_ERROR " + error + error.stack); }
});
`)).toEqual(observed);
}, 180_000);
