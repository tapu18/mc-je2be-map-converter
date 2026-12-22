// #1196: where Java 26.3 puts the item frames of a template that a LOAD structure block places with each rotation and mirror,
// and what happens to the frames and their items when a later load covers them.
// JE2BE_FRAME_RESULTS=1 rewrites results.java.json.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import { JavaServer } from "@je2be/bridge";
import { nbtToPlain } from "@je2be/core";
import { JavaWorld } from "../../packages/converter/src/java-world.ts";
import { loadScenarioDatapack, startScenarioJava } from "../../packages/bridge/src/scenario/datapack.ts";

const resultsFile = new URL("./results.java.json", import.meta.url);
/** The frames of bedrock.servers.test.ts. `pos` is the frame's block, and the support is the stone at 3 2 2. */
const frames: {pos: [number, number, number]; facing: number; glow: boolean; item?: string; rotation: number}[] = [
  {pos: [3, 1, 2], facing: 0, glow: false, item: "diamond", rotation: 1},
  {pos: [3, 3, 2], facing: 1, glow: true, item: "emerald", rotation: 2},
  {pos: [3, 2, 1], facing: 2, glow: false, item: "gold_ingot", rotation: 3},
  {pos: [3, 2, 3], facing: 3, glow: false, item: "clock", rotation: 5},
  {pos: [2, 2, 2], facing: 4, glow: true, item: "gold_block", rotation: 6},
  {pos: [4, 2, 2], facing: 5, glow: false, rotation: 0},
];
/** From the middle of the block towards the support, as Java saves a frame. */
const toSupport = [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]] as const;
const entity = ({pos, facing, glow, item, rotation}: typeof frames[number]) => {
  const at = pos.map((n, i) => n + 0.5 + toSupport[facing]![i]! * 15 / 32);
  return `{pos:[${at.map(n => n + "d")}],blockPos:[${pos}],nbt:{id:"minecraft:${glow ? "glow_item_frame" : "item_frame"}",Facing:${facing}b,ItemRotation:${rotation}b,block_pos:[I;${pos}],Tags:["frame"]${item ? `,Item:{id:"minecraft:${item}",count:1}` : ""}}}`;
};
const size = [6, 4, 5];
const room = `{DataVersion:5023,size:[${size}],palette:[{Name:"minecraft:stone"}],blocks:[{pos:[3,2,2],state:0}],entities:[${frames.map(entity)}]}`;
const airBlocks = Array.from({length: size[0]! * size[1]! * size[2]!}, (_, i) => [Math.floor(i / 20), Math.floor(i / 5) % 4, i % 5])
  .map(pos => `{pos:[${pos}],state:${pos.join() === "3,2,2" ? 0 : 1}}`);
const air = `{DataVersion:5023,size:[${size}],palette:[{Name:"minecraft:stone"},{Name:"minecraft:air"}],blocks:[${airBlocks}],entities:[]}`;
const rotations = ["NONE", "CLOCKWISE_90", "CLOCKWISE_180", "COUNTERCLOCKWISE_90"];
const mirrors = ["NONE", "LEFT_RIGHT", "FRONT_BACK"];
const cases = rotations.flatMap((rotation, i) => mirrors.map((mirror, j) => ({rotation, mirror, at: [8 + i * 16, -50, 8 + j * 16] as const})));
const pack = {structures: {"probe:room": room, "probe:air": air}, functions: {}};

it("records where Java puts the frames of a rotated or mirrored template and what a later load does to them", async () => {
  const java = await startScenarioJava(pack, undefined, options => JavaServer.start({...options, forceload: [0, 0, 79, 79]}));
  const results: Record<string, unknown> = {};
  let saved: Record<string, any>[];
  try {
    await loadScenarioDatapack(java, pack, []);
    const run = (command: string) => java.exec(command);
    const block = (name: string, rotation = "NONE", mirror = "NONE") =>
      `structure_block[mode=load]{mode:"LOAD",name:"${name}",posX:0,posY:1,posZ:0,sizeX:6,sizeY:4,sizeZ:5,rotation:"${rotation}",mirror:"${mirror}",ignoreEntities:0b}`;
    const pulse = async ([x, y, z]: readonly number[]) => { await run(`setblock ${x} ${y + 1} ${z} redstone_block`); await run(`setblock ${x} ${y + 1} ${z} air`); };
    for (const {rotation, mirror, at} of cases) {
      expect(await run(`setblock ${at.join(" ")} ${block("probe:room", rotation, mirror)}`)).toContain("Changed");
      await pulse(at);
    }
    // Rooms that a later load covers: the same room again, after a kill as the maps do, and a room of air.
    const covers = {again: [8, -50, 72], killed: [24, -50, 72], air: [40, -50, 72], killedAir: [56, -50, 72]} as const;
    for (const at of Object.values(covers)) { await run(`setblock ${at.join(" ")} ${block("probe:room")}`); await pulse(at); }
    const inRoom = ([x, y, z]: readonly number[]) => `x=${x},y=${y + 1},z=${z},dx=5,dy=3,dz=4`;
    results.killed = {
      killed: await run(`kill @e[tag=frame,${inRoom(covers.killed)}]`),
      killedAir: await run(`kill @e[tag=frame,${inRoom(covers.killedAir)}]`),
    };
    await pulse(covers.again);
    await pulse(covers.killed);
    await run(`data modify block ${covers.air.join(" ")} name set value "probe:air"`);
    await pulse(covers.air);
    await run(`data modify block ${covers.killedAir.join(" ")} name set value "probe:air"`);
    await pulse(covers.killedAir);
    await new Promise(resolve => setTimeout(resolve, 3000));
    results.covered = Object.fromEntries(await Promise.all(Object.entries(covers).map(async ([name, at]) => [name, {
      frames: await run(`execute if entity @e[tag=frame,${inRoom(at)}]`),
      items: await run(`execute if entity @e[type=item,${inRoom(at).replace(/dx=5,dy=3,dz=4/, "dx=5,dy=6,dz=4")}]`),
    }])));
    await java.dump({});
    saved = [...new JavaWorld(java.worldDirectory).entities("minecraft:overworld", false)].map(e => nbtToPlain(e) as Record<string, any>)
      .filter(e => String(e.id).endsWith("item_frame"));
    expect(saved.length).toBeGreaterThan(0);
  } finally { await java.stop(); }
  // Each frame by its block relative to the LOAD block, as `x y z`.
  results.placed = Object.fromEntries(cases.map(({rotation, mirror, at}) => [`${rotation} ${mirror}`, saved
    .map(e => ({block: e.Pos.map((n: number, i: number) => Math.floor(n) - at[i]!), id: e.id.slice(10), facing: e.Facing, item: e.Item?.id?.slice(10), rotation: e.ItemRotation}))
    .filter(e => e.block.every((n: number) => n >= -8 && n < 8))
    .map(e => ({...e, block: e.block.join(" ")}))
    .sort((a, b) => a.block.localeCompare(b.block))]));
  if (process.env.JE2BE_FRAME_RESULTS) writeFileSync(resultsFile, JSON.stringify(results, null, 1) + "\n");
  expect(results).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
}, 300_000);
