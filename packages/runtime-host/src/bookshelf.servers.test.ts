import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, rewriteResources } from "@je2be/bridge";
import { layFloorSource } from "../../bridge/src/poc-kit.ts";
import { parseSnbt, writeNbt, type MappingTables, type NbtCompound } from "@je2be/core";
import { JavaWorld, fixedJavaVersion, javaGrammarSources, loadRewriteContext, setupJavaGrammar, writeInitPack } from "@je2be/converter";
import { collectDatapacks } from "../../converter/src/datapacks.ts";
import { TemplateStructures } from "../../converter/src/template-structures.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";

const shelf = "8 80 10";
const player = "Librarian";
const order = [4, 1, 5, 0, 3, 2];
const authors = ["Aster", "Birch", "Cedar", "Dahlia", "Elm", "Fern", "Wrong author"];
const content = (slot: number) => `Items[{Slot:${slot}b}].components.minecraft:written_book_content`;
const match = (slot: number, author: number) => `if data block ${shelf} ${content(slot)}{author:${JSON.stringify(authors[author])}}`;
const keyCheck = `execute ${authors.slice(0, 6).map((_, slot) => match(slot, slot)).join(" ")} run give @s tripwire_hook`;
const room = `place template probe:library ${shelf}`;
const loot = (book: number) => `loot replace entity @s weapon.mainhand loot probe:book_${book}`;
const datapack = {
  functions: {
    ...Object.fromEntries(authors.map((_, i) => [`probe:book_${i}`, [loot(i)]])),
    "probe:unlock": [keyCheck],
    "probe:key": ["give @s tripwire_hook"],
    "probe:wrong": [`function probe:check_author {slot:4,author:${JSON.stringify(authors[6])}}`],
    "probe:check_author": [
      `$execute if data block ${shelf} Items[{Slot:$(slot)b}].components.minecraft:written_book_content{author:"$(author)"} run function probe:key`,
    ],
    "probe:read": [`execute store result score length probe run data get block ${shelf} ${content(4)}.author`],
    "probe:empty": [`execute unless data block ${shelf} ${content(4)} run give @s tripwire_hook`],
    "probe:reset": [room],
    "probe:replace": [`clone 12 80 10 12 80 10 ${shelf}`],
  },
  lootTables: Object.fromEntries(authors.map((author, i) => [`probe:book_${i}`, {pools: [{rolls: 1, entries: [{
    type: "minecraft:item", name: "minecraft:written_book", modifier: [
      {type: "minecraft:set_components", components: {"minecraft:written_book_content": {title: `Volume ${i}`, author}}},
      {type: "minecraft:set_written_book_pages", pages: [{raw: "A clue"}], mode: "append"},
    ],
  }]}]}])),
};

it("matches Java bookshelf author checks, saved books, and generated room placement in BDS (#1077)", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const resources = await rewriteResources();
  const {mappings} = loadRewriteContext(resources, "snbt");
  const java = await startScenarioJava(datapack, undefined, JavaServer.startCarpet);
  let currentJava = java;
  const template = join(java.worldDirectory, "generated/probe/structure");
  mkdirSync(template, {recursive: true});
  const tag = parseSnbt('{DataVersion:4671,size:[1,1,1],palette:[{Name:"minecraft:chiseled_bookshelf",Properties:{facing:"north",slot_0_occupied:"false",slot_1_occupied:"false",slot_2_occupied:"false",slot_3_occupied:"false",slot_4_occupied:"false",slot_5_occupied:"false"}}],blocks:[{pos:[0,0,0],state:0,nbt:{id:"minecraft:chiseled_bookshelf",Items:[]}}],entities:[]}') as NbtCompound;
  writeFileSync(join(template, "library.nbt"), gzipSync(writeNbt({name: "", tag}, "java")));
  const templates = new TemplateStructures(mappings);
  templates.addGenerated(java.worldDirectory, new JavaWorld(java.worldDirectory).generatedStructures());
  const checkJava = async (fn: string, expected: boolean) => {
    await currentJava.exec(`clear ${player} tripwire_hook`);
    await currentJava.exec(`execute as ${player} run function probe:${fn}`);
    expect((await currentJava.exec(`clear ${player} tripwire_hook 0`)).includes("Found 1"), fn).toBe(expected);
  };
  const clickJava = async (slot: number, book?: number) => {
    await currentJava.exec(`clear ${player}`);
    if (book !== undefined) await currentJava.exec(`execute as ${player} run function probe:book_${book}`);
    await currentJava.exec(`player ${player} look at ${[8.85, 8.5, 8.15][slot % 3]} ${slot < 3 ? 80.78 : 80.22} 10.05`);
    await currentJava.exec(`player ${player} use once`);
    await javaTicks(currentJava, 5);
  };
  let converted: ReturnType<typeof collectDatapacks>;
  try {
    await loadScenarioDatapack(java, datapack, []);
    converted = collectDatapacks(java.worldDirectory, {mappings, blocksJson: resources.blocksJson, templates});
    expect(templates.generatedIssues).toEqual([expect.objectContaining({id: "probe:library", kind: "partial", reason: expect.stringContaining("minecraft:chiseled_bookshelf")})]);
    expect(converted.report.diagnostics).toEqual([]);
    expect(converted.nativeCommands).toContainEqual([room, `execute positioned ${shelf} run structure load probe:library ~ ~ ~ 0_degrees none`]);
    await java.exec("tick freeze");
    await java.exec("fill 5 79 6 16 79 12 stone");
    await java.exec(`setblock ${shelf} chiseled_bookshelf[facing=north]`);
    await java.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await javaTicks(java, 12);
    await checkJava("empty", true);
    await checkJava("unlock", false);
    for (const slot of order) await clickJava(slot, slot === 4 ? 6 : slot);
    await checkJava("wrong", true);
    await checkJava("unlock", false);
    expect(await java.exec(`data get block ${shelf} ${content(4)}.author`)).toContain(authors[6]);
    await clickJava(4);
    await checkJava("empty", true);
    await clickJava(4, 4);
    await checkJava("wrong", false);
    await checkJava("unlock", true);
    currentJava = await java.restart();
    await currentJava.spawnFakePlayer(player, [8.5, 80, 8.5]);
    await checkJava("unlock", true);
    expect(await currentJava.exec(room)).toContain('Loaded template "probe:library"');
    expect(await currentJava.exec(`execute unless data block ${shelf} ${content(4)}`)).toContain("Test passed");
    await checkJava("empty", true);
    await checkJava("unlock", false);
  } finally {
    await currentJava.stop();
  }

  const root = mkdtempSync(join(tmpdir(), "je2be-shelf-runtime-"));
  try {
    writeInitPack(root, {objectives: [{objective: "probe", scores: [{participant: "length", score: 0}]}],
      datapacks: {schemaVersion: 1, packs: converted.packs}, nativeCommands: converted.nativeCommands,
      items: (JSON.parse(readFileSync(resources.mappingsJson, "utf8")) as MappingTables).items, templates: templates.assets});
    const pack = join(root, "behavior_packs", "je2be_init");
    const manifestPath = join(pack, "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts", "probe.js"), script);
    let bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      for (const phase of ["prepare", "restart"]) {
        if (phase === "restart") bds = await bds.restart();
        bds.console("scriptevent probe:shelves " + phase);
        const output = await bds.waitForLog(line => /SHELF_(DONE|ERROR)/.test(line), 45_000, phase);
        expect(output).toContain("SHELF_DONE " + phase);
      }
    } finally {
      await bds.stop();
    }
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

const script = `
import { Direction, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import { session } from "./main.js";
${layFloorSource}
const target = {x: 8, y: 80, z: 10};
const dimension = () => world.getDimension("overworld");
const state = () => dimension().getBlock(target).permutation.getState("books_stored");
const inventory = player => player.getComponent("minecraft:inventory").container;
const assert = (condition, message) => { if (!condition) throw Error(message); };
const context = player => ({executor: player.id, dimension: "minecraft:overworld", position: [8.5, 80, 8.5], rotation: [0, 0], anchor: "feet"});
function run(player, name) {
  const id = "probe:" + name;
  return session.execute({source: "function " + id, context: [], command: {name: "function",
    nodes: [{kind: "argument", name: "name", start: 9, end: 9 + id.length, value: {kind: "resource", id, tag: false}}]}}, context(player));
}
function check(player, name, expected) {
  const inv = inventory(player);
  inv.clearAll();
  const result = run(player, name);
  const hasKey = Array.from({length: inv.size}, (_, i) => inv.getItem(i)).some(item => item?.typeId === "minecraft:tripwire_hook");
  assert(hasKey === expected, name + " at mask " + state() + ": " + JSON.stringify(result));
}
async function click(player, slot, book) {
  const inv = inventory(player);
  inv.clearAll();
  run(player, "book_" + book);
  const stack = inv.getItem(0);
  assert(stack?.getComponent("minecraft:book")?.author === ${JSON.stringify(authors)}[book], "wrong loot book: " + stack?.typeId);
  const point = {x: [0.85, 0.5, 0.15][slot % 3], y: slot < 3 ? 0.22 : 0.78, z: 0};
  player.teleport(player.location, {facingLocation: {x: target.x + point.x, y: target.y + point.y, z: target.z}});
  await system.waitTicks(2);
  player.useItemInSlotOnBlock(0, target, Direction.North, point);
}
async function waitMask(expected) {
  for (let i = 0; i < 20 && state() !== expected; i++) await system.waitTicks(1);
  assert(state() === expected, "expected mask " + expected + ", got " + state());
  await system.waitTicks(10);
}
system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
  if (id !== "probe:shelves") return;
  try {
    const dim = dimension();
    while (!session || !dim.isChunkLoaded(target)) await system.waitTicks(1);
    if (message === "prepare") {
      await layFloor(dim, "fill 5 79 6 16 79 12 stone");
      dim.runCommand('setblock ${shelf} chiseled_bookshelf ["direction"=2]');
    }
    const first = spawnSimulatedPlayer({dimension: dim, x: 8.5, y: 80, z: 8.5}, "ShelfOne", GameMode.Survival);
    const second = spawnSimulatedPlayer({dimension: dim, x: 7.5, y: 80, z: 8.5}, "ShelfTwo", GameMode.Survival);
    await system.waitTicks(8);
    if (message === "prepare") {
      check(first, "empty", true);
      check(first, "unlock", false);
      let mask = 0;
      for (const [i, slot] of ${JSON.stringify(order)}.entries()) {
        await click(i % 2 ? second : first, slot, slot === 4 ? 6 : slot);
        mask |= [8, 16, 32, 1, 2, 4][slot];
        await waitMask(mask);
      }
      check(first, "wrong", true);
      check(first, "unlock", false);
      run(first, "read");
      assert(world.scoreboard.getObjective("probe").getScore("length") === 12, "data get did not read the wrong author");
      dim.runCommand("clone ${shelf} ${shelf} 12 80 10");
      // GameTest only fires the click with a held item, which still removes a book from an occupied slot.
      await click(first, 4, 4);
      await waitMask(61);
      check(first, "empty", true);
      await click(second, 4, 4);
      await waitMask(63);
      check(first, "wrong", false);
      check(first, "unlock", true);
    } else {
      await waitMask(63);
      check(first, "unlock", true);
      run(first, "reset");
      await waitMask(0);
      check(first, "empty", true);
      check(first, "unlock", false);
      let mask = 0;
      for (const slot of ${JSON.stringify(order)}) {
        await click(first, slot, slot);
        mask |= [8, 16, 32, 1, 2, 4][slot];
        await waitMask(mask);
      }
      check(first, "unlock", true);
      // The source contains the incorrect author, with the same mask and no interaction history at that location.
      run(first, "replace");
      await waitMask(63);
      check(first, "unlock", false);
      check(first, "empty", false);
      run(first, "reset");
      await waitMask(0);
      check(first, "empty", true);
    }
    first.remove();
    second.remove();
    console.log("SHELF_DONE " + message);
  } catch (error) {
    console.log("SHELF_ERROR " + error + "\\n" + error.stack);
  }
});
`;
