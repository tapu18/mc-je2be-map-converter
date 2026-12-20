import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { collectWarnings, convertWorld, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";

// #1132: containers saved with a loot table of a data pack hold the same items after the conversion. Java opens a twin of each.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const y = -60, z = 4, twinZ = 8, potZ = 12, pots = 48;
const item = (name: string, count?: number, components?: object, more: object = {}) => ({type: "minecraft:item", name: `minecraft:${name}`, ...more, modifier: [
  ...(count !== undefined ? [{type: "minecraft:set_count", count}] : []), ...(components ? [{type: "minecraft:set_components", components}] : []),
]});
const pool = (...entries: object[]) => ({rolls: 1, entries});
const nested = (value: string) => ({type: "minecraft:loot_table", value});
// The forms of the tables that the surveyed maps use: counts, can_place_on, item names, and books in nested tables.
const lootTables = {
  "probe:parts": {pools: [pool(item("redstone_torch", 6)), pool(item("quartz", 2)), pool(item("redstone", 10, {"minecraft:can_place_on": {blocks: "minecraft:smooth_stone"}}))]},
  "probe:sherds": {pools: [pool(item("angler_pottery_sherd", 1, {"minecraft:item_name": "Rod"})), pool(item("netherite_ingot", 7, {"minecraft:item_name": "Mold"}))]},
  "probe:books": {pools: [pool(nested("probe:book_a")), pool(nested("probe:book_b"))]},
  ...Object.fromEntries(["a", "b"].map(name => [`probe:book_${name}`, {pools: [pool(item("written_book", 1, {"minecraft:written_book_content": {title: name, author: "x", pages: ["p"]}}))]}])),
  "probe:swords": {pools: [{rolls: 30, entries: [item("iron_sword")]}]},
  "probe:pot": {pools: [pool(item("brick", 5, {"minecraft:custom_name": "B"}))]},
  "probe:choice": {pools: [pool(item("brick", 2), {type: "minecraft:empty"}, nested("probe:choice_inner"))]},
  "probe:choice_inner": {pools: [pool(item("clay_ball", 3))]},
  "probe:twice": {pools: [{rolls: 2, entries: [item("brick")]}]},
};
const containers = [["chest", "parts"], ["barrel", "sherds"], ["chest", "books"], ["hopper[enabled=false]", "swords"], ["white_shulker_box", "parts"], ["dispenser", "sherds"]] as const;
const xOf = (index: number) => 1 + 2 * index;
const potTable = (index: number) => index === 0 ? "pot" : index === 1 ? "twice" : "choice";
const potAt = (index: number) => [1 + 2 * (index % 8), y, potZ + 2 * Math.floor(index / 8)] as const;
type Totals = Record<string, number>;
const total = (stacks: readonly (readonly [string, number])[]): Totals => {
  const sum: Totals = {};
  for (const [id, count] of stacks) sum[id] = (sum[id] ?? 0) + count;
  return sum;
};
const kinds = (found: readonly string[]) => [...new Set(found)].sort();

it("gives containers of a converted world the loot of the data pack once", async () => {
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-saved-loot-"));
  try {
    const datapack = {functions: {}, lootTables};
    const server = await startScenarioJava(datapack);
    const java: Totals[] = [], javaPots: string[] = [];
    try {
      const place = async (at: string, block: string, table: string) => expect(await server.exec(`setblock ${at} ${block}{LootTable:"probe:${table}"}`)).toContain("Changed the block");
      await loadScenarioDatapack(server, datapack, []);
      const stacksIn = (text: string) => [...text.matchAll(/count: (\d+)[^{}]*?id: "minecraft:(\w+)"|id: "minecraft:(\w+)"[^{}]*?count: (\d+)/g)].map(m => [(m[2] ?? m[3])!, Number(m[1] ?? m[4])] as const);
      for (const [index, [block, table]] of containers.entries()) {
        const x = xOf(index);
        await place(`${x} ${y} ${z}`, block, table);
        await place(`${x} ${y} ${twinZ}`, block, table);
        // Unpacks the table. Slot by slot, so that names and pages cannot be taken for stacks.
        await server.exec(`execute if items block ${x} ${y} ${twinZ} container.* *`);
        const stacks: (readonly [string, number])[] = [];
        for (let slot = 0; slot < 27; slot++) {
          const id = /"minecraft:(\w+)"/.exec(await server.exec(`data get block ${x} ${y} ${twinZ} Items[${slot}].id`))?.[1];
          if (!id) break;
          stacks.push([id, Number(/: (\d+)/.exec(await server.exec(`data get block ${x} ${y} ${twinZ} Items[${slot}].count`))![1])]);
        }
        java.push(total(stacks));
        await server.exec(`setblock ${x} ${y} ${twinZ} air`);
      }
      for (let index = 0; index < pots; index++) {
        const at = potAt(index).join(" ");
        await place(at, "decorated_pot", potTable(index));
        await server.exec(`setblock ${at} air destroy`);
        const drop = await server.exec(`data get entity @e[type=item,limit=1,nbt=!{Item:{id:"minecraft:decorated_pot"}}] Item`);
        javaPots.push(stacksIn(drop).map(([id, count]) => `${id} ${count}`).join() || "nothing");
        await server.exec("kill @e[type=item]");
        await place(at, "decorated_pot", potTable(index));
      }
    } finally { await server.stop(); }
    expect(java).toEqual([
      {redstone_torch: 6, quartz: 2, redstone: 10}, {angler_pottery_sherd: 1, netherite_ingot: 7}, {written_book: 2}, {iron_sword: 5},
      {redstone_torch: 6, quartz: 2, redstone: 10}, {angler_pottery_sherd: 1, netherite_ingot: 7},
    ]);

    const converted = join(work, "converted");
    const report = convertWorld(server.worldDirectory, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    expect(collectWarnings(report).filter(w => w.code === "ITEM_CONTAINER_LOOT_TABLE").map(({where}) => where))
      .toEqual([`minecraft:overworld (${potAt(1).join(", ")}) の minecraft:decorated_pot`]);

    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { system, world } from "@minecraft/server";
import * as main from "./main.js";
const dim = () => world.getDimension("overworld"), xs = ${JSON.stringify(containers.map((_, index) => xOf(index)))}, pots = ${JSON.stringify(Array.from({length: pots}, (_, index) => potAt(index)))};
const container = x => dim().getBlock({x, y: ${y}, z: ${z}}).getComponent("minecraft:inventory").container;
const read = x => { const c = container(x); return Array.from({length: c.size}, (_, i) => c.getItem(i)).filter(Boolean).map(s => ({id: s.typeId.slice(10), count: s.amount, name: s.nameTag, on: s.getCanPlaceOn()})); };
const drops = () => dim().getEntities({type: "minecraft:item"});
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (!id.startsWith("probe:loot")) return;
 try {
  for (let i = 0; i < 400 && !(main.session && [...xs.map(x => [x, ${y}, ${z}]), ...pots].every(([x, y, z]) => dim().getBlock({x, y, z}))); i++) await system.waitTicks(1);
  await system.waitTicks(5);
  const result = {containers: xs.map(read), pots: []};
  if (id === "probe:loot1") {
   for (const x of xs) container(x).clearAll();
   for (const [x, y, z] of pots) {
    for (const e of drops()) e.remove();
    dim().runCommand("setblock "+x+" "+y+" "+z+" air destroy");
    const found = drops().map(e => e.getComponent("minecraft:item").itemStack).filter(s => s.typeId !== "minecraft:decorated_pot");
    result.pots.push({kind: found.map(s => s.typeId.slice(10)+" "+s.amount).join() || "nothing", name: found[0]?.nameTag});
   }
  }
  console.warn("LOOT_RESULT "+JSON.stringify(result));
 } catch (e) { console.warn("LOOT_ERROR "+e+e.stack); }
});
`);
    let bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 31 0 31 loot_probe");
      const result = async (event: string) => {
        bds.console(`scriptevent ${event} run`);
        const line = await bds.waitForLog(l => /LOOT_(RESULT|ERROR)/.test(l), 90_000, event);
        expect(line).not.toContain("LOOT_ERROR");
        return JSON.parse(line.split("LOOT_RESULT ")[1]!) as {containers: {id: string; count: number; name?: string; on: string[]}[][]; pots: {kind: string; name?: string}[]};
      };
      const first = await result("probe:loot1");
      expect(first.containers.map(stacks => total(stacks.map(({id, count}) => [id, count])))).toEqual(java);
      expect(kinds(first.containers[0]!.filter(({id}) => id === "redstone").map(({on}) => on.join()))).toEqual(["smooth_stone"]);
      expect(kinds(first.containers[1]!.map(({id, name}) => `${id} ${name}`))).toEqual(["angler_pottery_sherd Rod", "netherite_ingot Mold"]);
      expect(first.pots[0]).toEqual({kind: "brick 5", name: "B"});
      expect(javaPots[0]).toBe("brick 5");
      const choices = ["brick 2", "clay_ball 3", "nothing"];
      expect(kinds(javaPots.slice(2))).toEqual(choices);
      expect(kinds(first.pots.slice(2).map(({kind}) => kind))).toEqual(choices);
      bds = await bds.restart();
      // Filled once: what the player took does not come back.
      expect((await result("probe:loot2")).containers).toEqual(containers.map(() => []));
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
