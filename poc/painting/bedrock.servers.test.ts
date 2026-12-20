// #1181: BDS で絵画を構造物から置けるか。絵柄・向き・位置・タグが残るか、壁・重なり・看板・テレポートで消えるか。
// 構造物は変換器と同じ paintingStructures() で作る。Beta APIs は無効。
// JE2BE_PAINTING_RESULTS=1 を付けると results.bedrock.json を書き直す。
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { BedrockServer, createDataPack, paths } from "@je2be/bridge";
import { SCRIPT_API_VERSION } from "@je2be/converter";
import { bedrockMotif, child, nbtToPlain, paintingStructures, paintingVariantIds, readNbt } from "@je2be/core";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";

const resultsFile = new URL("./results.bedrock.json", import.meta.url);
const structures = Object.fromEntries(paintingStructures().map(([id, bytes]) => [id.slice("je2be:".length), bytes]));
const variants = paintingVariantIds().map(id => id.slice("minecraft:".length));
/** Every variant facing south on the wall z=0, and three in every facing inside a box. */
const south = variants.map((name, i) => ({name, facing: 0, block: [4 + (i % 10) * 6, -50 + Math.floor(i / 10) * 6, 1]}));
const box = ["alban", "pool", "graham"].flatMap((name, i) => [
  {name, facing: 0, block: [8 + i * 6, -58, 33]}, {name, facing: 2, block: [8 + i * 6, -58, 43]},
  {name, facing: 1, block: [29, -58, 35 + i * 3]}, {name, facing: 3, block: [5, -58, 35 + i * 3]},
]);
const cases = [...south, ...box];

const script = `
import { system, world } from "@minecraft/server";
const dim = () => world.getDimension("overworld");
const run = c => { try { return dim().runCommand(c).successCount; } catch (e) { return "error: " + String(e).split("\\n")[0]; } };
const wait = n => system.waitTicks(n);
const place = (name, x, y, z) => world.structureManager.place("je2be:" + name, dim(), {x, y, z}, {includeBlocks: false});
const all = () => dim().getEntities({type: "minecraft:painting"});
const fresh = before => all().filter(e => !before.has(e.id));
const ids = () => new Set(all().map(e => e.id));
const at = e => [e.location.x, e.location.y, e.location.z];
const cases = ${JSON.stringify(cases)};
async function probe() {
 const r = {};
 run("fill 0 -60 0 63 10 0 stone"); run("fill 0 -60 1 63 10 1 air");
 // A box with walls on four sides for the other facings.
 run("fill 4 -60 32 30 -55 44 stone"); run("fill 5 -60 33 29 -55 43 air");
 await wait(5);
 r.tags = {};
 for (const c of cases) {
  const before = ids();
  place("painting_" + c.name + "_" + c.facing, ...c.block);
  const placed = fresh(before);
  for (const e of placed) e.addTag("case");
  if (c.name === "alban" && c.facing === 0) r.tags = placed.map(e => e.getTags());
 }
 // A painting on glass, in the air, over another painting, and in place of a removed one in the same tick.
 run("fill 0 -60 0 2 -58 0 red_stained_glass");
 let before = ids(); place("painting_alban_0", 1, -59, 1); const glass = fresh(before);
 before = ids(); place("painting_alban_0", 4, -59, 6); const air = fresh(before);
 place("painting_kebab_0", 8, -59, 1);
 before = ids(); place("painting_aztec_0", 8, -59, 1); const overlap = fresh(before);
 // Bedrock drops a painting without a wall, or over another painting, in a later tick.
 r.sameTick = {glass: glass.length, air: air.length, overlap: overlap.length};
 await wait(2);
 r.kept = {glass: glass.filter(e => e.isValid).length, air: air.filter(e => e.isValid).length, overlap: overlap.filter(e => e.isValid).length};
 place("painting_kebab_0", 12, -59, 1);
 const old = all().find(e => Math.floor(e.location.x) === 12 && Math.floor(e.location.y) === -59);
 old.remove();
 before = ids(); place("painting_prairie_ride_0", 12, -59, 1);
 const replaced = fresh(before);
 r.replaced = replaced.map(at);
 // The map's gallery: the new 1×2 painting moves down over two wall signs.
 run('setblock 12 -60 1 wall_sign ["facing_direction"=3]'); run('setblock 12 -61 1 wall_sign ["facing_direction"=3]');
 replaced[0].teleport({x: 12.5, y: -60, z: 1.03125});
 r.teleported = at(replaced[0]);
 await wait(220);
 r.later = {teleported: replaced[0].isValid && at(replaced[0]), cases: dim().getEntities({type: "minecraft:painting", tags: ["case"]}).length, items: dim().getEntities({type: "minecraft:item"}).length};
 return r;
}
system.afterEvents.scriptEventReceive.subscribe(async ({id}) => {
 if (id !== "probe:run") return;
 try { console.warn("PAINTING_RESULT " + JSON.stringify(await probe())); } catch (e) { console.warn("PAINTING_ERROR " + e + e.stack); }
});
`;

it("places paintings of every variant from structures and keeps them where Java keeps them", async () => {
  const pack = createDataPack(structures);
  const manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0]});
  manifest.dependencies = [{module_name: "@minecraft/server", version: SCRIPT_API_VERSION}];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  mkdirSync(join(pack, "scripts"));
  writeFileSync(join(pack, "scripts/main.js"), script);
  let probed: Record<string, unknown>;
  try {
    const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 47]});
    try {
      bds.console("scriptevent probe:run x");
      await bds.waitForLog(l => /PAINTING_(RESULT|ERROR)/.test(l), 120_000, "probe");
      const line = bds.log.find(l => /PAINTING_(RESULT|ERROR)/.test(l))!;
      expect(line).not.toContain("PAINTING_ERROR");
      probed = JSON.parse(line.split("PAINTING_RESULT ")[1]!);
      expect((await bds.exec("structure save je2be:south 0 -60 1 63 10 1 true disk false")).result?.successCount).toBe(1);
      expect((await bds.exec("structure save je2be:box 4 -60 32 30 -55 44 true disk false")).result?.successCount).toBe(1);
    } finally { await bds.stop(); }
  } finally { rmSync(pack, {recursive: true, force: true}); }
  const db = join(paths.bedrockServer, "worlds/je2be-test/db");
  // What Bedrock saved of each painting that the cases placed: motif, direction and center.
  const saved = (name: string) => {
    const entities = child(child(readNbt(readSavedStructure(db, `je2be:${name}`), "bedrock").tag, "structure"), "entities");
    return (entities?.type === "list" ? entities.value.map(nbtToPlain) : []) as {Motif: string; Direction: number; Pos: number[]; Tags: string[]}[];
  };
  const paintings = [...saved("south"), ...saved("box")].filter(p => p.Tags.includes("case"))
    .map(({Motif, Direction, Pos}) => ({Motif, Direction, Pos: Pos.map(n => Math.round(n * 1e5) / 1e5)}))
    .sort((a, b) => a.Pos[0]! - b.Pos[0]! || a.Pos[1]! - b.Pos[1]! || a.Pos[2]! - b.Pos[2]!);
  // Bedrock keeps the motif and the facing of each structure (an unknown motif would become Kebab).
  expect(paintings.map(({Motif, Direction}) => `${Motif} ${Direction}`).sort()).toEqual(cases.map(({name, facing}) => `${bedrockMotif(name)} ${facing}`).sort());
  const result = {...probed!, saved: paintings};
  if (process.env.JE2BE_PAINTING_RESULTS) writeFileSync(resultsFile, JSON.stringify(result, null, 1) + "\n");
  expect(result).toEqual(JSON.parse(readFileSync(resultsFile, "utf8")));
}, 300_000);
