import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, paths, rewriteResources } from "@je2be/bridge";
import { convertWorld, collectWarnings, fixedJavaVersion, javaGrammarSources, setupJavaGrammar } from "@je2be/converter";
import { loadScenarioDatapack, startScenarioJava } from "../../bridge/src/scenario/datapack.ts";

// #1031: saved locks and locks changed by functions decide which held item opens a converted container. Java's side of the
// same clicks is in poc/container-lock/results.java.json. GameTest raises no event for an empty hand; container-locks.test.ts covers it.
const java = JSON.parse(readFileSync(new URL("../../../poc/container-lock/results.java.json", import.meta.url), "utf8")) as {
  keys: Record<string, Record<string, boolean>>; double: Record<string, Record<"stick" | "key", boolean[]>>;
};
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const y = -60, z = 12;
const at = {items: 4, name: 8, unsupported: 12, left: 16, right: 17, runtime: 22, count: 26};
const barrier = '{items:"minecraft:barrier"}';
const datapack = {functions: {
  "probe:lock": [`data modify block ${at.runtime} ${y} ${z} lock set value ${barrier}`],
  "probe:unlock": [`data remove block ${at.runtime} ${y} ${z} lock`],
  "probe:unlock_saved": [`data remove block ${at.name} ${y} ${z} lock`],
  "probe:rebuild": [`setblock ${at.count} ${y} ${z} air`, `setblock ${at.count} ${y} ${z} barrel`],
}};

it("opens locked containers of a converted world only with the key", async () => {
  // Without it the converter leaves out the functions. Which other tests run before this one differs in CI.
  await setupJavaGrammar(javaGrammarSources().find(source => source.version === fixedJavaVersion)!);
  const work = mkdtempSync(join(tmpdir(), "je2be-container-lock-"));
  try {
    const server = await startScenarioJava(datapack);
    try {
      for (const command of [
        `setblock ${at.items} ${y} ${z} barrel{lock:${barrier}}`,
        `setblock ${at.name} ${y} ${z} barrel{lock:{components:{custom_name:"x"}}}`,
        `setblock ${at.unsupported} ${y} ${z} barrel{lock:{components:{unbreakable:{}}}}`,
        `setblock ${at.left} ${y} ${z} chest[facing=north,type=left]{lock:${barrier}}`,
        `setblock ${at.right} ${y} ${z} chest[facing=north,type=right]`,
        `setblock ${at.runtime} ${y} ${z} barrel`,
        `setblock ${at.count} ${y} ${z} barrel{lock:{count:2}}`,
      ]) expect(await server.exec(command)).toContain("Changed the block");
      await loadScenarioDatapack(server, datapack, []);
    } finally { await server.stop(); }
    const converted = join(work, "converted");
    const report = convertWorld(server.worldDirectory, converted, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    expect(report.commands?.containerLocks).toEqual([
      {dimension: "minecraft:overworld", pos: [at.unsupported, y, z], container: "minecraft:barrel", reason: "lock condition: unsupported component minecraft:unbreakable"},
    ]);
    expect(collectWarnings(report).filter(w => w.code === "ITEM_CONTAINER_LOCK_UNSUPPORTED")).toHaveLength(1);

    const pack = join(converted, "behavior_packs/je2be_init");
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
import * as main from "./main.js";
/** The click went through to the block: a cancelled one raises no after event. */
const opened = [];
world.afterEvents.playerInteractWithBlock.subscribe(e => opened.push(e.block.x));
const call = id => ({source:"function "+id,context:[],command:{name:"function",nodes:[{kind:"argument",name:"name",parser:"minecraft:function",start:9,end:9+id.length,value:{kind:"resource",id,tag:false}}]}});
const run = id => { const r = main.session.execute(call(id)); if (r.status !== "executed" || !r.core.success && r.core.error !== "no result") throw Error(id+" "+JSON.stringify(r)); };
const dim = () => world.getDimension("overworld");
let who;
async function opens(x, id, {amount = 1, name, sneak = false} = {}) {
 who?.remove();
 await system.waitTicks(2);
 const near = {x: x + 0.5, y: ${y}, z: ${z} - 1.5};
 who = spawnSimulatedPlayer({...near, dimension: dim()}, "LockBob", GameMode.Survival);
 await system.waitTicks(5);
 who.teleport(near, {facingLocation: {x: x + 0.5, y: ${y} + 0.5, z: ${z} + 0.5}});
 const stack = new ItemStack(id, amount);
 if (name) stack.nameTag = name;
 who.selectedSlotIndex = 0;
 who.getComponent("minecraft:inventory").container.setItem(0, stack);
 who.isSneaking = sneak;
 await system.waitTicks(5);
 opened.length = 0;
 who.useItemInSlotOnBlock(0, {x, y: ${y}, z: ${z}}, Direction.North, {x: 0.5, y: 0.5, z: 0.5});
 await system.waitTicks(3);
 return opened.includes(x);
}
const at = ${JSON.stringify(at)}, barrier = "minecraft:barrier", stick = "minecraft:stick";
const first = async () => {
 const r = {};
 r.items = [await opens(at.items, stick), await opens(at.items, barrier)];
 r.name = [await opens(at.name, stick), await opens(at.name, stick, {name: "x"})];
 r.count = [await opens(at.count, "minecraft:stone"), await opens(at.count, "minecraft:stone", {amount: 2}), await opens(at.count, "minecraft:stone", {amount: 3})];
 r.unsupported = await opens(at.unsupported, stick);
 r.size = dim().getBlock({x: at.left, y: ${y}, z: ${z}}).getComponent("minecraft:inventory").container.size;
 r.double = [await opens(at.left, stick), await opens(at.left, barrier), await opens(at.right, stick), await opens(at.right, barrier)];
 r.sneak = await opens(at.items, "minecraft:stone", {sneak: true});
 r.runtime = [await opens(at.runtime, stick)];
 run("probe:lock"); r.runtime.push(await opens(at.runtime, stick), await opens(at.runtime, barrier));
 run("probe:unlock"); r.runtime.push(await opens(at.runtime, stick));
 run("probe:lock"); run("probe:unlock_saved");
 r.unlockedSaved = await opens(at.name, stick);
 run("probe:rebuild"); r.rebuilt = await opens(at.count, stick);
 // Outside the runtime, as a command block that stays in Bedrock would.
 dim().runCommand("setblock "+at.left+" ${y} ${z} air");
 await system.waitTicks(5);
 dim().runCommand("setblock "+at.left+" ${y} ${z} barrel");
 r.replaced = await opens(at.left, stick);
 return r;
};
const second = async () => ({runtime: [await opens(at.runtime, stick), await opens(at.runtime, barrier)], items: await opens(at.items, stick), unlockedSaved: await opens(at.name, stick), rebuilt: await opens(at.count, stick), replaced: await opens(at.left, stick)});
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (!id.startsWith("probe:run")) return;
 try {
  for (let i = 0; i < 400 && !(main.session && dim().getBlock({x: at.count, y: ${y}, z: ${z}})); i++) await system.waitTicks(1);
  console.warn("LOCK_RESULT "+JSON.stringify(await (id === "probe:run1" ? first : second)()));
 } catch (e) { console.warn("LOCK_ERROR "+e+e.stack); }
});
`);
    let bds = await BedrockServer.start({world: converted, betaApis: true, worldSettings: "preserve"});
    try {
      await bds.exec("tickingarea add 0 0 0 31 0 31 lock_probe");
      const result = async (event: string) => {
        bds.console(`scriptevent ${event} run`);
        const line = await bds.waitForLog(l => /LOCK_(RESULT|ERROR)/.test(l), 90_000, event);
        expect(line).not.toContain("LOCK_ERROR");
        return JSON.parse(line.split("LOCK_RESULT ")[1]!) as Record<string, unknown>;
      };
      const name = java.keys['{components:{custom_name:"x"}}']!, count = java.keys["{count:2}"]!;
      const half = (clicked: number, held: "stick" | "key") => java.double[`locked 8, clicked ${clicked}`]![held][0];
      expect(await result("probe:run1")).toEqual({
        items: [false, true],
        name: [name.stick, name["stick[custom_name=x]"]],
        count: [count.stone, count["stone 2"], count["stone 3"]],
        unsupported: true,
        size: 54,
        double: [half(8, "stick"), half(8, "key"), half(9, "stick"), half(9, "key")],
        // Not cancelled. A simulated player then places no block; the client test of #1006 saw it placed.
        sneak: true,
        runtime: [true, false, true, true],
        unlockedSaved: true, rebuilt: true, replaced: true,
      });
      bds = await bds.restart();
      expect(await result("probe:run2")).toEqual({runtime: [false, true], items: false, unlockedSaved: true, rebuilt: true, replaced: true});
    } finally { await bds.stop(); }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
