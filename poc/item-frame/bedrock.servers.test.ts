// #1196: how BDS places frame blocks of a `.mcstructure` with each rotation and mirror, and whether a frame that a later
// `structure load`, `setblock` or `fill` replaces drops its item. Beta APIs stay off.
// JE2BE_FRAME_RESULTS=1 rewrites results.bedrock.json.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, paths } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { buildMcstructure, child, nbt, nbtToPlain, readNbt, type StructureSpec } from "@je2be/core";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";

const resultsFile = new URL("./results.bedrock.json", import.meta.url);
const item = (name: string) => nbt.compound({Name: nbt.string(name), Count: nbt.byte(1), Damage: nbt.short(0), WasPickedUp: nbt.byte(0)});
/** A frame on every side of the stone in the middle, each with its own item and item rotation. */
const frames: {pos: [number, number, number]; facing: number; glow: boolean; item?: string; rotation: number}[] = [
  {pos: [3, 1, 2], facing: 0, glow: false, item: "minecraft:diamond", rotation: 1},
  {pos: [3, 3, 2], facing: 1, glow: true, item: "minecraft:emerald", rotation: 2},
  {pos: [3, 2, 1], facing: 2, glow: false, item: "minecraft:gold_ingot", rotation: 3},
  {pos: [3, 2, 3], facing: 3, glow: false, item: "minecraft:clock", rotation: 5},
  {pos: [2, 2, 2], facing: 4, glow: true, item: "minecraft:gold_block", rotation: 6},
  {pos: [4, 2, 2], facing: 5, glow: false, rotation: 0},
];
const room: StructureSpec = {size: [6, 4, 5], fillAir: false, blocks: [
  {pos: [3, 2, 2], name: "minecraft:stone", states: {}},
  ...frames.map(({pos, facing, glow, item: name, rotation}) => ({
    pos, name: glow ? "minecraft:glow_frame" : "minecraft:frame", states: {facing_direction: facing, item_frame_map_bit: false, item_frame_photo_bit: false},
    blockEntity: nbt.compound({
      id: nbt.string(glow ? "GlowItemFrame" : "ItemFrame"), ItemRotation: nbt.float(rotation * 45), ItemDropChance: nbt.float(1),
      ...(name && {Item: item(name)}),
    }),
  })),
]};
const air: StructureSpec = {size: [6, 4, 5], fillAir: true, blocks: [{pos: [3, 2, 2], name: "minecraft:stone", states: {}}]};
const structures = {room: buildMcstructure(room), air: buildMcstructure(air)};
const rotations = ["0_degrees", "90_degrees", "180_degrees", "270_degrees"];
const mirrors = ["none", "x", "z"];
const cases = rotations.flatMap((rotation, i) => mirrors.map((mirror, j) => ({rotation, mirror, at: [i * 8, -58, j * 8]})));

const script = `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = c => { try { return dim().runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const wait = n => system.waitTicks(n);
const items = () => dim().getEntities({type: "minecraft:item"}).map(e => e.getComponent("minecraft:item").itemStack.typeId).sort();
const cases = ${JSON.stringify(cases)};
async function probe() {
 const r = {};
 for (const {rotation, mirror, at} of cases) r[rotation + " " + mirror] = run("structure load je2be:room " + at.join(" ") + " " + rotation + " " + mirror);
 await wait(5);
 const [a, b, c, d] = [0, 8, 16, 24].map(x => [x, -58, 24]);
 for (const at of [a, b, c, d]) run("structure load je2be:room " + at.join(" "));
 await wait(5);
 r.items = items();
 // Replace the frames of four rooms: by the same structure, by its air, by setblock and by fill.
 r.again = run("structure load je2be:room " + a.join(" "));
 r.air = run("structure load je2be:air " + b.join(" "));
 r.setblock = run("setblock " + [c[0] + 3, c[1] + 2, c[2] + 1].join(" ") + " air");
 r.fill = run("fill " + d.join(" ") + " " + [d[0] + 5, d[1] + 3, d[2] + 4].join(" ") + " air replace glow_frame");
 r.destroy = run("setblock " + [d[0] + 3, d[1] + 1, d[2] + 2].join(" ") + " air destroy");
 await wait(40);
 r.later = items();
 return r;
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("FRAME_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("FRAME_ERROR " + e + e.stack); }
});
`;

type Frame = {pos: number[]; name: string; states: Record<string, unknown>; entity: Record<string, any>};
/** Every non-air block of a saved structure, with its block entity. */
function savedBlocks(db: string, name: string): Frame[] {
  const structure = child(readNbt(readSavedStructure(db, name), "bedrock").tag, "structure");
  const plain = nbtToPlain(structure!) as any, size = (nbtToPlain(child(readNbt(readSavedStructure(db, name), "bedrock").tag, "size")!) as number[]);
  const palette = plain.palette.default.block_palette as {name: string; states: Record<string, unknown>}[];
  const data = plain.palette.default.block_position_data as Record<string, {block_entity_data?: Record<string, any>}>;
  const found: Frame[] = [];
  (plain.block_indices[0] as number[]).forEach((index, i) => {
    if (index < 0 || palette[index]!.name === "minecraft:air") return;
    const pos = [Math.floor(i / (size[1]! * size[2]!)), Math.floor(i / size[2]!) % size[1]!, i % size[2]!];
    const {x: _x, y: _y, z: _z, ...entity} = data[i]?.block_entity_data ?? {};
    found.push({pos, name: palette[index]!.name, states: palette[index]!.states, entity});
  });
  return found;
}

it("rotates and mirrors the frame blocks of a structure and keeps or drops their items", async () => {
  const pack = createDataPack(structures);
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), script);
  let probed: Record<string, unknown>;
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 31, 31]});
    try {
      bds.console("scriptevent probe:run x");
      await bds.waitForLog(l => /FRAME_(RESULT|ERROR)/.test(l), 120_000, "probe");
      const line = bds.log.find(l => /FRAME_(RESULT|ERROR)/.test(l))!;
      expect(line).not.toContain("FRAME_ERROR");
      probed = JSON.parse(line.split("FRAME_RESULT ")[1]!);
      for (const {rotation, mirror, at} of cases) {
        expect((await bds.exec(`structure save je2be:${rotation}_${mirror} ${at.join(" ")} ${at[0]! + 5} ${at[1]! + 3} ${at[2]! + 5} false disk true`)).result?.successCount).toBe(1);
      }
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
  const db = join(paths.bedrockServer, "worlds/je2be-test/db");
  const placed = Object.fromEntries(cases.map(({rotation, mirror}) => [`${rotation} ${mirror}`, savedBlocks(db, `je2be:${rotation}_${mirror}`).map(({pos, name, states, entity}) => ({
    pos: pos.join(" "), name, facing: states.facing_direction, item: entity.Item?.Name, rotation: entity.ItemRotation,
  }))]));
  const result = {...probed!, placed};
  if (process.env.JE2BE_FRAME_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
}, 300_000);
