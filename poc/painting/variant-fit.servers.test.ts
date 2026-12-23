// #1200: 1×1 の絵画を、壁や空きが足りない 2×1 の絵柄に変えたとき、Java と BDS が絵画を残すか落とすか。
// Java は data modify、BDS は古い絵画を消した同じ tick に新しい絵柄の構造物を置く。
// JE2BE_PAINTING_RESULTS=1 を付けると results.variant-fit.json を書き直す。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, JavaServer } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { paintingStructures } from "@je2be/core";
import { javaTicks } from "../../packages/bridge/src/scenario/run.ts";

const resultsFile = new URL("./results.variant-fit.json", import.meta.url);
/** The kebab at (x, y, 1) becomes a pool, which also covers x+1. Blocks are [Java, Bedrock]: `wall` behind the second half, `front` in it. */
const cases: Record<string, {wall?: [string, string]; front?: [string, string]}> = {
  free: {}, noWall: {wall: ["air", "air"]}, otherPainting: {},
  stone: {front: ["stone", "stone"]}, slab: {front: ["stone_slab", "smooth_stone_slab"]}, carpet: {front: ["white_carpet", "white_carpet"]},
  ladder: {front: ["ladder[facing=south]", 'ladder ["facing_direction"=3]']}, sign: {front: ["oak_wall_sign[facing=south]", 'wall_sign ["facing_direction"=3]']},
  torch: {front: ["wall_torch[facing=south]", 'torch ["torch_facing_direction"="north"]']}, water: {front: ["water", "water"]}, cobweb: {front: ["cobweb", "web"]},
  glassWall: {wall: ["glass", "glass"]}, slabWall: {wall: ["stone_slab", "smooth_stone_slab"]}, fenceWall: {wall: ["oak_fence", "oak_fence"]},
  chestWall: {wall: ["chest", "chest"]}, signWall: {wall: ["oak_sign", "standing_sign"]}, repeaterWall: {wall: ["repeater", "unpowered_repeater"]},
};
const names = Object.keys(cases);
const at = (name: string): [number, number] => { const i = names.indexOf(name); return [3 + (i % 11) * 5, -58 + Math.floor(i / 11) * 5]; };
const blocks = (edition: 0 | 1) => ["fill 0 -60 0 63 -45 0 stone", "fill 0 -60 1 63 -45 3 air", ...names.flatMap(name => {
  const [x, y] = at(name), {wall, front} = cases[name]!;
  return [...wall ? [`setblock ${x + 1} ${y} 0 ${wall[edition]}`] : [], ...front ? [`setblock ${x + 1} ${y} 1 ${front[edition]}`] : []];
})];

async function measureJava() {
  const java = await JavaServer.start({});
  try {
    for (const command of blocks(0)) await java.exec(command);
    const summon = (tag: string, x: number, y: number) => java.exec(`summon painting ${x} ${y} 1 {variant:"minecraft:kebab",facing:0b,Tags:["${tag}"]}`);
    for (const name of names) await summon(name, ...at(name));
    await summon("second", at("otherPainting")[0] + 1, at("otherPainting")[1]);
    const written: Record<string, boolean> = {}, kept: Record<string, boolean> = {};
    for (const name of names) written[name] = (await java.exec(`data modify entity @e[tag=${name},limit=1] variant set value "minecraft:pool"`)).includes("Modified");
    // Java looks at the wall and the space every 100 ticks.
    await javaTicks(java, 220);
    for (const name of names) kept[name] = (await java.exec(`execute if entity @e[tag=${name}]`)).includes("Test passed");
    return {written, kept};
  } finally { await java.stop(); }
}

const script = `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const cases = ${JSON.stringify(Object.fromEntries(names.map(name => [name, at(name)])))};
const paintings = () => dim().getEntities({type: "minecraft:painting"});
const place = (name, x, y) => {
 const before = new Set(paintings().map(e => e.id));
 world.structureManager.place("je2be:painting_" + name + "_0", dim(), {x, y, z: 1}, {includeBlocks: false});
 return paintings().find(e => !before.has(e.id));
};
async function probe() {
 for (const command of ${JSON.stringify(blocks(1))}) dim().runCommand(command);
 const placed = {}, sameTick = {}, keptNextTick = {}, kept = {};
 for (const name in cases) placed[name] = place("kebab", ...cases[name]);
 place("kebab", cases.otherPainting[0] + 1, cases.otherPainting[1]);
 await system.waitTicks(20);
 for (const name in cases) {
  placed[name].remove();
  // The center of a pool lies in its eastern block.
  placed[name] = place("pool", cases[name][0] + 1, cases[name][1]);
  sameTick[name] = !!placed[name]?.isValid;
 }
 await system.waitTicks(1);
 for (const name in cases) keptNextTick[name] = placed[name].isValid;
 await system.waitTicks(220);
 for (const name in cases) kept[name] = placed[name].isValid;
 return {sameTick, keptNextTick, kept};
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("PAINTING_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("PAINTING_ERROR " + e + e.stack); }
});
`;
async function measureBedrock() {
  const pack = createDataPack(Object.fromEntries(paintingStructures().map(([id, bytes]) => [id.slice("je2be:".length), bytes])));
  try {
    const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
    manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
    writeFileSync(manifestPath, JSON.stringify(manifest));
    mkdirSync(join(pack, "scripts"));
    writeFileSync(join(pack, "scripts/main.js"), script);
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 15]});
    try {
      bds.console("scriptevent probe:run x");
      await bds.waitForLog(l => /PAINTING_(RESULT|ERROR)/.test(l), 60_000, "probe");
      const line = bds.log.find(l => /PAINTING_(RESULT|ERROR)/.test(l))!;
      expect(line).not.toContain("PAINTING_ERROR");
      return JSON.parse(line.split("PAINTING_RESULT ")[1]!);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
}

it("records which variants that do not fit are dropped", async () => {
  const result = {java: await measureJava(), bedrock: await measureBedrock()};
  if (process.env.JE2BE_PAINTING_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
});
