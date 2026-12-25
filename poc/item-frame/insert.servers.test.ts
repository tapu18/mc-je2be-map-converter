// #1222: what a script on the stable API can read of the item that a player put into a frame block, and how to empty, copy and
// fill the frame. Only the test copy turns the Beta APIs on, for the simulated player.
// JE2BE_FRAME_RESULTS=1 rewrites results.insert.json.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, layFloorSource } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";

const resultsFile = new URL("./results.insert.json", import.meta.url);
const script = `
import { BlockPermutation, Direction, GameMode, ItemStack, StructureSaveMode, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
${layFloorSource}
const wait = n => system.waitTicks(n);
const attempt = f => { try { return f(); } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const describe = stack => stack && {type: stack.typeId, name: stack.nameTag, lore: stack.getLore(), damage: stack.getComponent("minecraft:durability")?.damage,
 properties: Object.fromEntries(stack.getDynamicPropertyIds().map(id => [id, stack.getDynamicProperty(id)]))};
async function probe() {
 const dim = world.getDimension("overworld"), events = [], r = {};
 const at = (x, y = -57, z = 8) => dim.getBlock({x, y, z});
 const frame = facing => BlockPermutation.resolve("minecraft:frame", {facing_direction: facing});
 const read = block => ({block: block.typeId, stack: describe(attempt(() => block.getItemStack(1, true)))});
 const drops = () => dim.getEntities({type: "minecraft:item"}).map(e => describe(e.getComponent("minecraft:item").itemStack));
 const clear = () => { for (const e of dim.getEntities({type: "minecraft:item"})) e.remove(); };
 world.beforeEvents.playerInteractWithBlock.subscribe(e => events.push(["before", e.block.typeId, e.isFirstEvent, describe(e.itemStack), read(e.block).stack?.type]));
 world.afterEvents.playerInteractWithBlock.subscribe(e => events.push(["after", e.block.typeId, e.isFirstEvent, describe(e.itemStack), describe(e.beforeItemStack), read(e.block).stack?.type]));
 world.beforeEvents.playerBreakBlock.subscribe(e => events.push(["beforeBreak", e.block.typeId]));
 world.afterEvents.playerBreakBlock.subscribe(e => events.push(["afterBreak", e.brokenBlockPermutation.type.id]));
 world.afterEvents.entityHitBlock.subscribe(e => events.push(["hit", e.hitBlock.typeId, read(e.hitBlock).stack?.type]));
 const take = () => events.splice(0);
 await layFloor(dim, "fill 0 -58 0 30 -58 20 stone");
 const player = spawnSimulatedPlayer({dimension: dim, x: 4.5, y: -57, z: 6.5}, "Framer", GameMode.Survival);
 await wait(10);
 const inv = player.getComponent("minecraft:inventory").container;
 const clock = new ItemStack("minecraft:clock"); clock.nameTag = "Heart"; clock.setLore(["one", "two"]);
 const sword = new ItemStack("minecraft:iron_sword"); sword.nameTag = "Blade"; sword.setDynamicProperty("probe:data", "kept"); sword.getComponent("minecraft:durability").damage = 7;
 const use = async (x, stack, y = -57) => {
  player.teleport({x: x + 0.5, y: -57, z: 6.5}, {facingLocation: {x: x + 0.5, y: y + 0.1, z: 8.5}});
  inv.clearAll(); if (stack) inv.setItem(0, stack);
  await wait(10);
  const used = attempt(() => player.useItemInSlotOnBlock(0, {x, y, z: 8}, Direction.Up, {x: 0.5, y: 0.06, z: 0.5}));
  await wait(3);
  return {used, left: describe(inv.getItem(0)), ...read(at(x, y)), events: take()};
 };
 at(4).setPermutation(frame(1));
 r.component = attempt(() => String(at(4).getComponent("minecraft:item_frame")));
 r.empty = read(at(4));
 r.stackable = await use(4, clock);
 at(6).setPermutation(frame(1));
 r.single = await use(6, sword);
 r.rotate = await use(4, new ItemStack("minecraft:apple"));
 at(20).setPermutation(BlockPermutation.resolve("minecraft:glow_frame", {facing_direction: 1}));
 r.glowEmpty = read(at(20)); r.glow = await use(20, new ItemStack("minecraft:clock", 3));
 player.setGameMode(GameMode.Adventure);
 at(22).setPermutation(frame(1));
 r.adventure = await use(22, clock);
 player.setGameMode(GameMode.Survival);
 // Copy the block with its item to another place and facing up.
 const copy = attempt(() => world.structureManager.createFromWorld("probe:frame", dim, {x: 4, y: -57, z: 8}, {x: 4, y: -57, z: 8}, {includeEntities: false, saveMode: StructureSaveMode.Memory}));
 r.copied = typeof copy === "string" ? copy : attempt(() => { world.structureManager.place(copy, dim, {x: 10, y: -57, z: 8}); return read(at(10)); });
 await wait(3); r.copiedLater = read(at(10));
 clear();
 r.samePermutation = attempt(() => { at(10).setPermutation(frame(1)); return read(at(10)); });
 r.emptied = attempt(() => { at(10).setType("minecraft:air"); at(10).setPermutation(frame(1)); return read(at(10)); });
 await wait(3); r.emptiedLater = read(at(10)); r.emptiedDrops = drops();
 // Hits: the first takes the item out, the next breaks the frame.
 take(); clear();
 for (const x of [4, 6]) {
  player.teleport({x: x + 0.5, y: -57, z: 6.5}, {facingLocation: {x: x + 0.5, y: -57, z: 8.5}});
  for (const n of ["hit1", "hit2"]) {
   await wait(10);
   const did = attempt(() => player.breakBlock({x, y: -57, z: 8}, Direction.Up)); await wait(2); attempt(() => player.stopBreakingBlock()); await wait(3);
   r[n + "." + x] = {did, ...read(at(x)), events: take(), drops: drops()}; clear();
  }
 }
 // Support: a frame on a side whose wall is missing, and one whose wall goes.
 at(14).setPermutation(frame(2)); at(16, -57, 9).setType("minecraft:stone"); at(16).setPermutation(frame(2)); await wait(5);
 r.unsupported = [read(at(14)).block, read(at(16)).block]; at(16, -57, 9).setType("minecraft:air"); await wait(5);
 r.unsupportedLater = [read(at(14)).block, read(at(16)).block, drops()];
 player.remove();
 return r;
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("FRAME_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("FRAME_ERROR " + e + e.stack); }
});
`;

it("reads, copies and empties a frame that a player filled", async () => {
  const pack = createDataPack({});
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}, {module_name: "@minecraft/server-gametest", version: "1.0.0-beta"}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"), {recursive: true});
  writeFileSync(join(pack, "scripts/main.js"), script);
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    let line: string;
    try {
      bds.console("scriptevent probe:run x");
      await bds.waitForLog(l => /FRAME_(RESULT|ERROR)/.test(l), 60_000, "probe");
      line = bds.log.find(l => /FRAME_(RESULT|ERROR)/.test(l))!;
    } finally { await bds.stop(); }
    expect(line).not.toContain("FRAME_ERROR");
    const result = JSON.parse(line.split("FRAME_RESULT ")[1]!);
    if (process.env.JE2BE_FRAME_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
    expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
  } finally { rmSync(pack, {recursive: true, force: true}); }
}, 120_000);
