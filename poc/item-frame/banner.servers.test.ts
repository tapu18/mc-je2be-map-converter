// #1468: how Java upgrades the banner tags of 1.20.4, which Bedrock banner Chunker makes of them, and what BDS keeps of a banner in
// a frame that a structure placed. JE2BE_FRAME_RESULTS=1 rewrites results.banner.json.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, expect, it } from "vitest";
import { BedrockServer, createDataPack, JavaServer, paths } from "@je2be/bridge";
import { convertWorld, editBlockEntities, SCRIPT_API_VERSION } from "@je2be/converter";
import { bannerTable, bannerTablePath, buildMcstructure, child, nbt, nbtToPlain, parseSnbt, readNbt, writeNbt, type NbtCompound } from "@je2be/core";
import { rewriteResources } from "../../packages/bridge/src/rewrite-resources.ts";
import { readSavedStructure } from "../../packages/bridge/src/saved-structure.ts";
import servers from "../../tools/servers.json" with { type: "json" };

const resultsFile = new URL("./results.banner.json", import.meta.url);
const results = JSON.parse(readFileSync(resultsFile, "utf8")) as Record<string, unknown>;
const record = Boolean(process.env.JE2BE_FRAME_RESULTS);
function check(name: string, value: unknown): void {
  if (record) results[name] = value; else expect(value).toEqual(results[name]);
}
afterAll(() => { if (record) writeFileSync(resultsFile, JSON.stringify(results, null, 1) + "\n"); });

const codes = "b bl br tl tr bs ts ls rs cs ms drs dls ss cr sc bt tt bts tts ld rd lud rud mc mr vh hh vhr hhb bo cbo gra gru bri glb cre sku flo moj pig".split(" ");
const allLayers = codes.map((code, index) => `{Color:${index % 16},Pattern:"${code}"}`).join();
const one = (layer: string, more = "") => `{${more}BlockEntityTag:{Patterns:[${layer}]}}`;
const tags: Record<string, [item: string, tag: string]> = {
  "all patterns": ["white_banner", one(allLayers)],
  ...Object.fromEntries([1, 2, 4, 8, 16, 32, 64, 128].map(flags => [`HideFlags ${flags}`, ["white_banner", one('{Color:5,Pattern:"mr"}', `HideFlags:${flags},`)]])),
  "HideFlags 32 without patterns": ["white_banner", "{HideFlags:32}"], "no patterns": ["red_banner", "{BlockEntityTag:{Patterns:[]}}"],
  "with an id": ["red_banner", '{BlockEntityTag:{id:"minecraft:banner",Patterns:[{Color:1,Pattern:"mr"}]}}'],
  "unknown code": ["red_banner", one('{Color:1,Pattern:"zz"},{Color:2,Pattern:"mr"}')], "no code": ["red_banner", one("{Color:1}")],
  "no color": ["red_banner", one('{Pattern:"mr"}')], "color 99": ["red_banner", one('{Color:99,Pattern:"mr"}')], "color -1": ["red_banner", one('{Color:-1,Pattern:"mr"}')],
};
type Items = { Slot: number; [key: string]: unknown }[];

it("upgrades the banner tags of 1.20.4", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-banner-")), pack = join(work, "pack"), names = Object.keys(tags);
  try {
    // Java upgrades the items of a structure from its DataVersion.
    const items = Object.values(tags).map(([id, tag], slot) => `{Slot:${slot}b,id:"minecraft:${id}",Count:1b,tag:${tag}}`);
    const template = parseSnbt(`{DataVersion:3700,size:[1,1,1],entities:[],palette:[{Name:"minecraft:barrel"}],blocks:[{state:0,pos:[0,0,0],nbt:{id:"minecraft:barrel",Items:[${items.join()}]}}]}`) as NbtCompound;
    mkdirSync(join(pack, "data/probe/structure"), { recursive: true });
    writeFileSync(join(pack, "pack.mcmeta"), JSON.stringify({ pack: { description: "", pack_format: 101, min_format: 101, max_format: 999 } }));
    writeFileSync(join(pack, "data/probe/structure/banners.nbt"), gzipSync(writeNbt({ name: "", tag: template }, "java")));
    const java = await JavaServer.start({ datapacks: [pack], forceload: [0, 0, 15, 15] });
    try {
      expect(await java.exec("place template probe:banners 2 -60 2")).toContain("Loaded template");
      // Patterns that came after 1.20.4.
      await java.exec('setblock 4 -60 2 barrel{Items:[{Slot:0b,id:"minecraft:white_banner",count:1,components:{"minecraft:banner_patterns":[{color:"red",pattern:"minecraft:flow"},{color:"red",pattern:"minecraft:guster"}]}}]}');
      const upgraded: Record<string, unknown> = {};
      for (const [index, name] of names.entries()) {
        const reply = await java.exec(`data get block 2 -60 2 Items[${index}]`);
        upgraded[name] = (nbtToPlain(parseSnbt(reply.slice(reply.indexOf("{")))) as { components?: unknown }).components ?? null;
      }
      check("java", upgraded);
      await java.exec("save-all flush");
    } finally { await java.stop(); }
    const output = join(work, "out");
    convertWorld(java.worldDirectory, output, { java: paths.java, chunkerJar: join(paths.servers, "tools", `chunker-cli-${servers.chunker.version}.jar`), rewrite: await rewriteResources() });
    const chunker: Record<string, unknown> = {};
    const read = (x: number, name: (slot: number) => string) => ({ dimension: "minecraft:overworld", pos: [x, -60, 2] as [number, number, number], apply: (be: NbtCompound) => {
      for (const { Slot, Damage, tag } of (nbtToPlain(be) as { Items: Items }).Items) chunker[name(Slot)] = { Damage, Patterns: (tag as { Patterns?: unknown } | undefined)?.Patterns ?? null };
      return false;
    } });
    editBlockEntities(join(output, "db"), [read(2, slot => names[slot]!), read(4, () => "flow and guster")]);
    check("chunker", chunker);
  } finally { rmSync(work, { recursive: true, force: true }); }
}, 180_000);

const frames: Record<string, string> = {
  ...Object.fromEntries(Array.from({ length: 16 }, (_, data) => [`color ${data}`, `Damage:${data}s`])),
  "all patterns": `Damage:15s,tag:{Patterns:[${allLayers}]}`, "newer patterns": 'Damage:1s,tag:{Patterns:[{Color:1,Pattern:"flw"},{Color:2,Pattern:"gus"}]}',
};
const script = `
import { ItemStack, system, world } from "@minecraft/server";
const names = ${JSON.stringify(Object.keys(frames))};
const attempt = run => { try { return run(); } catch (e) { return String(e); } };
function probe() {
 const dim = world.getDimension("overworld"), info = stack => stack && [stack.typeId, stack.localizationKey];
 const shown = Object.fromEntries(names.map((name, i) => {
  const at = {x: 1 + i % 8 * 2, y: -60, z: 2 + Math.floor(i / 8) * 2};
  world.structureManager.place("je2be:banner_" + i, dim, at);
  return [name, info(dim.getBlock(at).getItemStack(1, true))];
 }));
 const loot = world.getLootTableManager();
 return {shown, made: ["banner", "white_banner"].map(id => attempt(() => info(new ItemStack("minecraft:" + id)))), loot: loot.generateLootFromTable(loot.getLootTable(${JSON.stringify(bannerTablePath)})).map(info)};
}
system.afterEvents.scriptEventReceive.subscribe(({id}) => {
 if (id === "probe:run") console.warn("BANNER_RESULT " + JSON.stringify(attempt(probe)));
});
`;

it("keeps the color and the patterns of a banner in a frame", async () => {
  const structures = Object.fromEntries(Object.values(frames).map((item, index) => [`banner_${index}`, buildMcstructure({ size: [1, 1, 1], fillAir: false, blocks: [{
    pos: [0, 0, 0], name: "minecraft:frame", states: { facing_direction: 1, item_frame_map_bit: false, item_frame_photo_bit: false },
    blockEntity: nbt.compound({ id: nbt.string("ItemFrame"), ItemDropChance: nbt.float(1), ItemRotation: nbt.float(0), Item: parseSnbt(`{Name:"minecraft:banner",Count:1b,WasPickedUp:0b,${item}}`) }),
  }] })]));
  const pack = createDataPack(structures), manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  manifest.modules.push({ type: "script", language: "javascript", entry: "scripts/main.js", uuid: crypto.randomUUID(), version: [0, 1, 0] });
  manifest.dependencies = [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }];
  writeFileSync(manifestPath, JSON.stringify(manifest));
  for (const dir of ["scripts", "loot_tables/je2be"]) mkdirSync(join(pack, dir), { recursive: true });
  writeFileSync(join(pack, "scripts/main.js"), script);
  writeFileSync(join(pack, `loot_tables/${bannerTablePath}.json`), JSON.stringify(bannerTable()));
  try {
    const bds = await BedrockServer.start({ behaviorPacks: [pack], tickingArea: [0, 0, 31, 31] });
    try {
      bds.console("scriptevent probe:run x");
      const line = await bds.waitForLog(l => l.includes("BANNER_RESULT "), 60_000, "probe");
      check("bedrock", JSON.parse(line.split("BANNER_RESULT ")[1]!));
      await bds.waitTicks(20);
      expect((await bds.exec("structure save je2be:banners 0 -60 0 15 -60 15 false disk true")).result?.successCount).toBe(1);
    } finally { await bds.stop(); }
    const saved = child(readNbt(readSavedStructure(join(paths.bedrockServer, "worlds", "je2be-test", "db"), "je2be:banners"), "bedrock").tag, "structure");
    const data = child(child(child(saved, "palette"), "default"), "block_position_data") as NbtCompound;
    const found = Object.fromEntries([...data.value.values()].map(entry => {
      const { x, z, Item } = nbtToPlain(child(entry, "block_entity_data")!) as { x: number; z: number; Item: { Name: string; Damage: number; tag?: { Patterns?: unknown } } };
      return [Object.keys(frames)[(z - 2) / 2 * 8 + (x - 1) / 2]!, { Name: Item.Name, Damage: Item.Damage, Patterns: Item.tag?.Patterns ?? null }];
    }));
    for (const [name, item] of Object.entries(frames)) {
      const written = nbtToPlain(parseSnbt(`{${item}}`)) as { Damage: number; tag?: { Patterns: unknown } };
      expect(found[name], name).toEqual({ Name: "minecraft:banner", Damage: written.Damage, Patterns: written.tag?.Patterns ?? null });
    }
  } finally { rmSync(pack, { recursive: true, force: true }); }
}, 120_000);
