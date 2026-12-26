import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources } from "@je2be/bridge";
import { collectWarnings, convertWorld, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava, type ScenarioJavaVersion } from "../../bridge/src/scenario/datapack.ts";

// #1606: tools that a Java 1.20.4 pack drops with `summon item … {Item:{…,tag:{…}}}` keep their data and work in adventure mode.
// No test player joins 1.20.4, so Java 26.3 opens the 1.20.4 world and its player picks up the items that 1.20.4 summoned.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const bot = "ToolBot", y = -60, front = 11;
const drop = (item: string) => `summon item 8.5 -59 8.5 {Item:${item}}`;
const pickaxe = drop(`{id:"minecraft:iron_pickaxe",Count:1b,tag:{HideFlags:8,Unbreakable:1b,CanDestroy:["minecraft:stone","glass"],display:{Name:'{"text":"Pick","color":"red"}',Lore:['{"text":"one"}','"two"']}}}`);
const states = drop('{id:"minecraft:iron_shovel",Count:1b,tag:{CanDestroy:["minecraft:oak_log[axis=x]"]}}');
const datapack = {functions: {"probe:give": [
  pickaxe,
  drop(`{id:"minecraft:gold_block",Count:4b,tag:{CanPlaceOn:["minecraft:emerald_block"],display:{Name:'"Block"'}}}`),
  drop(`{id:"minecraft:written_book",Count:1b,tag:{title:"Route",author:"Guide",pages:['{"text":"first"}','"second"']}}`),
  states,
]}};
/** Each on a block of its own. `use` places the gold block on top of one in the floor. */
const trials = [
  {block: "stone", x: 3, act: "break"}, {block: "glass", x: 5, act: "break"}, {block: "cobblestone", x: 7, act: "break"}, {block: "granite", x: 9, act: "break"},
  {block: "emerald_block", x: 11, act: "use"}, {block: "iron_block", x: 13, act: "use"},
] as const;
const height = (act: "break" | "use") => act === "break" ? y : y - 1;
/** Bedrock takes `stone` in these lists for every block that once shared its ID. */
const stones = ["andesite", "diorite", "granite", "polished_andesite", "polished_diorite", "polished_granite", "stone"].map(id => "minecraft:" + id);
/** The names of books are left out: Bedrock shows the title as the name. */
interface Held {id: string; count: number; name?: string; lore?: string[]; unbreakable: boolean; canBreak: string[]; canPlaceOn: string[]; pages?: string[]}
type Result = {held: Held[]; done: boolean[]};

type Json = null | string | number | boolean | Json[] | {[key: string]: Json};
const text = (value: Json | undefined): string => typeof value === "string" ? value : String((value as {text: string}).text);
function javaHeld(stack: {id: string; count: number; components?: Record<string, Json>}): Held {
  const get = (key: string) => stack.components?.["minecraft:" + key];
  const blocks = (key: string) => [get(key) ?? []].flat().map(predicate => (predicate as {blocks: string; state?: Json})).filter(({state}) => !state).map(({blocks}) => blocks).sort();
  const book = get("written_book_content") as {pages: Json[]} | undefined, lore = get("lore") as Json[] | undefined;
  return {id: stack.id, count: stack.count, ...(get("custom_name") !== undefined && {name: text(get("custom_name"))}), ...(lore && {lore: lore.map(text)}),
    unbreakable: get("unbreakable") !== undefined, canBreak: blocks("can_break"), canPlaceOn: blocks("can_place_on"),
    ...(book && {pages: book.pages.map(page => text((page as {raw?: Json}).raw ?? page))})};
}

it("picks up and uses the tools that a 1.20.4 function summons as Java does (#1606)", async () => {
  const source = javaGrammarSources().find(({version}) => version === "1.20.4")!, runtime = await setupJavaGrammar(source);
  const version: ScenarioJavaVersion = {runtime, packFormat: runtime.packFormat, packMinor: 0, functionDirectory: "functions"};
  const work = mkdtempSync(join(tmpdir(), "je2be-item-tags-"));
  try {
    const input = join(work, "java"), dropped = join(work, "dropped"), converted = join(work, "converted");
    let java: Result;
    const old = await startScenarioJava(datapack, version);
    try {
      await loadScenarioDatapack(old, datapack, [], version);
      for (const {block, x, act} of trials) expect(await old.exec(`setblock ${x} ${height(act)} ${front} ${block}`)).toContain("Changed the block");
      await old.dump({});
      cpSync(old.worldDirectory, input, {recursive: true});
      await old.exec("function probe:give");
      await old.dump({});
      cpSync(old.worldDirectory, dropped, {recursive: true});
    } finally { await old.stop(); }

    const server = await JavaServer.startCarpet({world: dropped, forceload: [0, 0, 15, 15]});
    try {
      const player = await server.spawnFakePlayer(bot, [8.5, y, 8.5]);
      await server.exec(`gamemode adventure ${bot}`);
      const inventory = async () => ((await server.dump({players: [player]})).players![player] as unknown as {Inventory: (Parameters<typeof javaHeld>[0] & {Slot: number})[]}).Inventory;
      await expect.poll(async () => (await inventory()).length, {timeout: 20_000}).toBe(4);
      const stacks = await inventory(), done: boolean[] = [];
      for (const {block, x, act} of trials) {
        const slot = stacks.find(({id}) => id === (act === "break" ? "minecraft:iron_pickaxe" : "minecraft:gold_block"))!.Slot;
        await server.moveFakePlayer(bot, [x + 0.5, y, front - 1.5]);
        await server.exec(`player ${bot} hotbar ${slot + 1}`);
        const at = [x + 0.5, y + (act === "break" ? 0.5 : 0), front + (act === "break" ? 0 : 0.5)] as [number, number, number];
        if (act === "use") await server.rightClickFakePlayer(bot, at);
        else {
          await server.exec(`player ${bot} look at ${at.join(" ")}`);
          await server.exec(`player ${bot} attack continuous`);
        }
        // An iron pickaxe breaks all of these in less than 2 seconds.
        await new Promise(resolve => setTimeout(resolve, 3000));
        await server.exec(`player ${bot} stop`);
        done.push((await server.exec(act === "break" ? `execute unless block ${x} ${y} ${front} ${block}` : `execute if block ${x} ${y} ${front} gold_block`)).includes("Test passed"));
      }
      java = {held: stacks.map(javaHeld).sort((a, b) => a.id < b.id ? -1 : 1), done};
    } finally { await server.stop(); }
    expect(java.done).toEqual([true, true, false, false, true, false]);

    const report = convertWorld(input, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    const lost = collectWarnings(report).filter(({code}) => code.startsWith("DP_"));
    expect(lost.map(({code, severity, what}) => [code, severity, what])).toEqual([
      // Bedrock cannot hide the blocks in the tooltip, nor test the states of a block.
      ["DP_SUMMON_NBT", "caution", pickaxe], ["DP_SUMMON_ITEM_ADVENTURE", "action", states],
    ]);
    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules.find((m: {type: string}) => m.type === "script").entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
const trials = ${JSON.stringify(trials)}, y = ${y}, z = ${front};
const plain = text => text.replace(/§./g, ""), ids = list => list.map(id => id.includes(":") ? id : "minecraft:" + id).sort();
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:tools") return;
 try {
  const dim = world.getDimension("overworld");
  while (!main.session || !trials.every(({x}) => dim.getBlock({x, y, z}))) await system.waitTicks(1);
  const p = spawnSimulatedPlayer({dimension: dim, x: 8.5, y, z: 8.5}, "${bot}", GameMode.Adventure);
  await system.waitTicks(5);
  const source = "function probe:give";
  const given = main.session.execute({source, context: [], command: {name: "function", nodes: [{kind: "argument", name: "name", start: 9, end: source.length, value: {kind: "resource", id: "probe:give", tag: false}}]}});
  if (given.status !== "executed" || !given.core.success && given.core.error !== "no result") throw Error(JSON.stringify(given));
  const slots = p.getComponent("minecraft:inventory").container;
  for (let i = 0; i < 200 && slots.emptySlotsCount > slots.size - 4; i++) await system.waitTicks(1);
  const stacks = Array.from({length: slots.size}, (_, slot) => ({slot, stack: slots.getItem(slot)})).filter(({stack}) => stack);
  const held = stacks.map(({stack}) => {
   const lore = stack.getLore(), book = stack.getComponent("minecraft:book");
   return {id: stack.typeId, count: stack.amount, ...(stack.nameTag !== undefined && !book && {name: plain(stack.nameTag)}), ...(lore.length && {lore: lore.map(plain)}),
    unbreakable: stack.getComponent("minecraft:durability")?.unbreakable ?? false, canBreak: ids(stack.getCanDestroy()), canPlaceOn: ids(stack.getCanPlaceOn()),
    ...(book && {pages: book.contents.map(plain)})};
  }).sort((a, b) => a.id < b.id ? -1 : 1);
  const done = [];
  for (const {block, x, act} of trials) {
   const slot = stacks.find(({stack}) => stack.typeId === (act === "break" ? "minecraft:iron_pickaxe" : "minecraft:gold_block")).slot;
   p.teleport({x: x + 0.5, y, z: z - 1.5});
   p.selectedSlotIndex = slot;
   await system.waitTicks(5);
   const at = {x, y, z};
   if (act === "break") { p.lookAtBlock(at); p.breakBlock(at); } else p.useItemInSlotOnBlock(slot, {x, y: y - 1, z}, Direction.Up);
   await system.waitTicks(60);
   p.stopBreakingBlock();
   done.push(act === "break" ? dim.getBlock(at).typeId !== "minecraft:" + block : dim.getBlock(at).typeId === "minecraft:gold_block");
   await system.waitTicks(5);
  }
  console.warn("TOOL_RESULT " + JSON.stringify({held, done}));
 } catch (e) { console.warn("TOOL_ERROR " + e + e.stack); }
});
`);
    const bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 15 0 15 tool_probe");
      bds.console("scriptevent probe:tools run");
      const line = await bds.waitForLog(l => /TOOL_(RESULT|ERROR)/.test(l), 90_000, "summoned tools");
      expect(line).not.toContain("TOOL_ERROR");
      const actual = JSON.parse(line.split("TOOL_RESULT ")[1]!) as Result;
      expect(actual.done).toEqual(java.done.map((done, index) => done || trials[index]!.block === "granite"));
      expect(actual.held).toEqual(java.held.map(item => item.canBreak.includes("minecraft:stone") ? {...item, canBreak: ["minecraft:glass", ...stones].sort()} : item));
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
