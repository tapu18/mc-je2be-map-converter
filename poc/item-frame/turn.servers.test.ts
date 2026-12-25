// #1417: whether one structure per item is enough for all facings of a frame, by turning the block in the script that placed it,
// and whether blocks and heads can be the item. JE2BE_FRAME_RESULTS=1 rewrites results.turn.json.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { buildMcstructure, nbt } from "@je2be/core";

const resultsFile = new URL("./results.turn.json", import.meta.url);
const items = ["clock", "barrier", "light_weighted_pressure_plate", "player_head", "iron_sword", "pink_concrete"];
const structures = Object.fromEntries(items.flatMap(item => [false, true].map(glow => [`${glow ? "glow" : "plain"}_${item}`, buildMcstructure({size: [1, 1, 1], fillAir: false, blocks: [{
  pos: [0, 0, 0], name: glow ? "minecraft:glow_frame" : "minecraft:frame", states: {facing_direction: 1, item_frame_map_bit: false, item_frame_photo_bit: false},
  blockEntity: nbt.compound({id: nbt.string(glow ? "GlowItemFrame" : "ItemFrame"), ItemDropChance: nbt.float(1), ItemRotation: nbt.float(45),
    Item: nbt.compound({Name: nbt.string("minecraft:" + item), Count: nbt.byte(1), Damage: nbt.short(0), WasPickedUp: nbt.byte(0)})}),
}]})])));
const script = `
import { system, world } from "@minecraft/server";
const items = ${JSON.stringify(items)}, directions = [[0,-1,0],[0,1,0],[0,0,-1],[0,0,1],[-1,0,0],[1,0,0]];
async function probe() {
 const dim = world.getDimension("overworld"), at = (x, z) => dim.getBlock({x, y: -50, z}), all = [];
 const read = ({x, z}) => { const b = at(x, z); return [b.typeId, b.permutation.getState("facing_direction") ?? null, b.typeId === "minecraft:air" ? null : b.getItemStack(1, true)?.typeId ?? null]; };
 for (const [i, item] of items.entries()) for (const glow of ["plain", "glow"]) for (let facing = 0; facing < 6; facing++) {
  const x = 2 + facing * 4, z = 2 + (i * 2 + (glow === "glow" ? 1 : 0)) * 4, d = directions[facing];
  // Only the block that holds the turned frame is there.
  dim.getBlock({x: x - d[0], y: -50 - d[1], z: z - d[2]}).setType("minecraft:stone");
  world.structureManager.place("je2be:" + glow + "_" + item, dim, {x, y: -50, z});
  at(x, z).setPermutation(at(x, z).permutation.withState("facing_direction", facing));
  all.push({name: glow + "." + item + "." + facing, x, z, now: read({x, z})});
 }
 // A second item in the same block, without emptying it first.
 world.structureManager.place("je2be:plain_barrier", dim, {x: 2, y: -50, z: 2});
 at(2, 2).setPermutation(at(2, 2).permutation.withState("facing_direction", 0));
 const swapped = read({x: 2, z: 2});
 await system.waitTicks(40);
 const drops = dim.getEntities({type: "minecraft:item"}).length;
 return {frames: Object.fromEntries(all.map(f => [f.name, [f.now, read(f)]])), swapped, swappedLater: read({x: 2, z: 2}), drops};
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("FRAME_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("FRAME_ERROR " + e + e.stack); }
});
`;

it("turns a placed frame to any facing with its item", async () => {
  const pack = createDataPack(structures);
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"), {recursive: true});
  writeFileSync(join(pack, "scripts/main.js"), script);
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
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
