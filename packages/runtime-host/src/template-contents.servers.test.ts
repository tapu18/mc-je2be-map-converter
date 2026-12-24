import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources, waitBedrockTicks } from "@je2be/bridge";
import { collectWarnings, convertWorld, INIT_LOG_MARK } from "@je2be/converter";
import { child, nbtToPlain, readNbt, readSnbtCompound, StringReader, writeNbt, type NbtTag } from "@je2be/core";
import { readSavedStructure } from "../../bridge/src/saved-structure.ts";
import { waitForJavaChunk } from "../../bridge/src/java.ts";
import { javaTicks } from "../../bridge/src/scenario/run.ts";

// #1067: what the scenario datapack/load-structure-contents cannot see. Where a click reaches the interactions of a rotated room,
// the block entities that Bedrock keeps (book, pot, its own loot tables), a room in a chunk that is not loaded, and a restart.
// Beta APIs stay off. The template is synthetic and has the data version of the maps that save their rooms in `generated/`.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
const block = (pos: number[], state: number, nbt: string) => `{pos:[${pos}],state:${state},nbt:{${nbt}}}`;
const entity = (pos: string, nbt: string) => `{pos:[${pos}],blockPos:[${pos.split(",").map(n => Math.floor(parseFloat(n)))}],nbt:{${nbt}}}`;
const template = `{DataVersion:4671,size:[5,3,3],
palette:[{Name:"minecraft:lectern",Properties:{facing:"north",has_book:"true",powered:"false"}},{Name:"minecraft:decorated_pot",Properties:{cracked:"false",facing:"north",waterlogged:"false"}},
 {Name:"minecraft:chest",Properties:{facing:"north",type:"single",waterlogged:"false"}},{Name:"minecraft:barrel",Properties:{facing:"up",open:"false"}},
 {Name:"minecraft:oak_sign",Properties:{rotation:"0",waterlogged:"false"}},{Name:"minecraft:red_bed",Properties:{facing:"north",occupied:"false",part:"foot"}},{Name:"minecraft:stone"}],
blocks:[${[
  block([0, 0, 0], 0, 'id:"minecraft:lectern",Page:1,Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:"one"},{raw:{translate:"%s / %s",with:["two","three"]}},{raw:"four"}]}}}'),
  block([2, 0, 0], 1, 'id:"minecraft:decorated_pot",sherds:["minecraft:brick","minecraft:arms_up_pottery_sherd","minecraft:brick","minecraft:brick"],item:{id:"minecraft:stone",count:5}'),
  block([4, 0, 0], 2, 'id:"minecraft:chest",LootTable:"minecraft:chests/simple_dungeon"'),
  block([0, 0, 2], 3, 'id:"minecraft:barrel",lock:{items:"minecraft:barrier"},Items:[{Slot:5b,id:"minecraft:apple",count:3}]'),
  block([2, 0, 2], 4, 'id:"minecraft:sign",front_text:{messages:["hello","","",""],color:"black",has_glowing_text:0b}'),
  block([4, 0, 2], 5, 'id:"minecraft:bed"'),
  "{pos:[1,0,1],state:6}",
]}],
entities:[${[
  entity("0.5d,1.0d,0.5d", 'id:"minecraft:interaction",Tags:["room","tall"],width:0.6f,height:2.0f'),
  entity("3.5d,1.0d,2.25d", 'id:"minecraft:interaction",Tags:["room","wide"],width:1.5f,height:0.5f'),
  entity("1.25d,1.0d,0.75d", 'id:"minecraft:marker",Tags:["room","mark"],Rotation:[30f,0f]'),
  entity("1.5d,1.03125d,1.5d", 'id:"minecraft:item_frame",Tags:["room"],Facing:1b,Item:{id:"minecraft:stone",count:1}'),
]}]}`;
/** Bedrock's `page` counts spreads of two pages (#1265). */
const books = `{DataVersion:4671,size:[4,1,1],palette:[{Name:"minecraft:lectern",Properties:{facing:"north",has_book:"true",powered:"false"}}],entities:[],
blocks:[${[0, 1, 2, 3].map(page => block([page, 0, 0], 0, `id:"minecraft:lectern",Page:${page},Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:"1"},{raw:"2"},{raw:"3"},{raw:"4"}]}}}`))}]}`;
const booksAt = [24, -60, 24] as const, bookPositions = [24, 25, 26, 27].map(x => `${x} -58 24`);
/** LOAD blocks. `far` puts its room into a chunk that Bedrock has not loaded. */
const loads = {
  half: {at: [24, -60, 8], rotation: "CLOCKWISE_180", posX: 0},
  left: {at: [8, -60, 8], rotation: "COUNTERCLOCKWISE_90", posX: 0},
  far: {at: [8, -60, 24], rotation: "NONE", posX: 48},
} as const;
const power = ({at: [x, y, z]}: {at: readonly [number, number, number]}) => `${x} ${y + 1} ${z}`;
/** Offsets from the middle of the bottom of each box: inside and outside of every edge that a click can meet. */
const aims: Record<string, [x: number, y: number][]> = {tall: [[0, 0.3], [0.25, 0.3], [-0.25, 0.3], [0.35, 0.3], [-0.35, 0.3], [0, 1.9], [0, 2.1]], wide: [[0, 0.3], [0.7, 0.3], [-0.7, 0.3], [0.8, 0.3], [-0.8, 0.3], [0, 0.45], [0, 0.55]]};
type Click = {room: "half" | "left"; tag: string; from: [number, number, number]; hit: boolean};

async function javaClicks(java: JavaServer): Promise<Click[]> {
  const clicks: Click[] = [];
  const bot = "RoomBot";
  await java.spawnFakePlayer(bot, [16, -58, 20]);
  await java.exec(`attribute ${bot} minecraft:gravity base set 0`);
  for (const room of ["half", "left"] as const) {
    const [bx, , bz] = loads[room].at;
    for (const [tag, offsets] of Object.entries(aims)) {
      const target = `@e[type=interaction,tag=${tag},x=${bx - 5},y=-60,z=${bz - 5},dx=10,dy=5,dz=10,limit=1]`;
      const [x, y, z] = (await java.exec(`data get entity ${target} Pos`)).match(/-?\d+(?:\.\d+)?(?=d)/g)!.map(Number) as [number, number, number];
      for (const [dx, dy] of offsets) {
        await java.exec(`tp ${bot} ${x + dx} ${y + dy - 1.62} ${z - 2.5} 0 0`);
        await java.rightClickFakePlayer(bot);
        await javaTicks(java, 2);
        clicks.push({room, tag, from: [x + dx, y + dy, z - 2.5], hit: (await java.exec(`data remove entity ${target} interaction`)).includes("Modified")});
      }
    }
  }
  return clicks;
}

it("restores the contents of rotated rooms so that clicks, books and late chunks agree with Java", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-load-contents-"));
  try {
    const source = join(work, "java"), world = join(work, "bedrock");
    let clicks: Click[], javaBook: string;
    const java = await JavaServer.startCarpet();
    try {
      const generated = join(java.worldDirectory, "generated/probe/structure");
      mkdirSync(generated, {recursive: true});
      for (const [name, snbt] of [["room", template], ["books", books]] as const) {
        writeFileSync(join(generated, `${name}.nbt`), gzipSync(writeNbt({name: "", tag: readSnbtCompound(new StringReader(snbt))}, "java")));
      }
      await java.exec("tick freeze");
      for (const {at, rotation, posX} of Object.values(loads)) {
        expect(await java.exec(`setblock ${at.join(" ")} structure_block[mode=load]{mode:"LOAD",name:"probe:room",posX:${posX},posY:2,posZ:0,sizeX:5,sizeY:3,sizeZ:3,rotation:"${rotation}",ignoreEntities:0b}`)).toContain("Changed the block");
      }
      expect(await java.exec(`setblock ${booksAt.join(" ")} structure_block[mode=load]{mode:"LOAD",name:"probe:books",posX:0,posY:2,posZ:0,sizeX:4,sizeY:1,sizeZ:1}`)).toContain("Changed the block");
      // The converted world is the one before any room was loaded. A saved forceload would load the far chunk in Bedrock too.
      await java.exec("forceload remove all");
      await java.dump({});
      cpSync(java.worldDirectory, source, {recursive: true});
      await java.exec("forceload add 0 0 63 63");
      for (const pos of [[8, -60, 8], [24, -60, 8], [8, -60, 24], booksAt, [56, -60, 24]] as const) await waitForJavaChunk(java, "minecraft:overworld", [...pos]);
      for (const load of [...Object.values(loads), {at: booksAt}]) await java.exec(`setblock ${power(load)} redstone_block`);
      expect(await java.exec("execute if entity @e[tag=room]")).toContain("Count: 12");
      clicks = await javaClicks(java);
      for (const [page, pos] of bookPositions.entries()) expect(await java.exec(`data get block ${pos} Page`)).toMatch(new RegExp(`: ${page}$`));
      javaBook = await java.exec("data get block 24 -58 8");
      expect(await java.exec("execute if items block 56 -58 26 container.5 apple")).toContain("Count: 3");
    } finally { await java.stop(); }
    expect(new Set(clicks.map(c => c.hit))).toEqual(new Set([true, false]));
    expect(javaBook).toContain("Page: 1");

    const report = convertWorld(source, world, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    const contents = collectWarnings(report).filter(w => w.code.startsWith("LOAD_") || w.code.startsWith("WORLD_STRUCTURE"));
    expect(new Set(contents.map(w => w.what))).toEqual(new Set(["probe:room"]));
    const details = (code: string) => contents.filter(w => w.code === code).map(w => w.detail).sort();
    expect(details("LOAD_CONTENTS_UNSUPPORTED")).toEqual([expect.stringContaining("oak_sign の文字")]);
    // The frame is a block of the structure (#1196).
    expect(details("LOAD_CONTENTS_APPROXIMATED")).toEqual([expect.stringContaining("decorated_pot の sherds"), expect.stringContaining("minecraft:interaction の response"),
      expect.stringContaining("minecraft:item_frame の Tags"), expect.stringContaining("ベッドの色")]);
    expect(contents).toHaveLength(5);

    const pack = join(world, "behavior_packs/je2be_init"), manifestPath = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.modules[0].entry = "scripts/probe.js";
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(join(pack, "scripts/probe.js"), `
import "./main.js";
import { system, world } from "@minecraft/server";
const clicks = ${JSON.stringify(clicks)};
const ops = {
 clicks: dim => clicks.map(({tag, from: [x, y, z]}) => dim.getEntitiesFromRay({x, y, z}, {x: 0, y: 0, z: 1}, {maxDistance: 3}).some(({entity}) => entity.hasTag(tag))),
 count: dim => dim.getEntities({tags: ["room"]}).length,
 far: dim => {
  const pending = world.getDynamicPropertyIds().filter(id => id.startsWith("je2be:load_contents:")).length;
  if (!dim.isChunkLoaded({x: 56, y: 0, z: 24})) return {pending};
  const item = dim.getBlock({x: 56, y: -58, z: 26})?.getComponent("minecraft:inventory")?.container.getItem(5);
  return {pending, item: item && [item.typeId, item.amount], entities: dim.getEntities({tags: ["room"], location: {x: 58, y: -57, z: 25}, maxDistance: 8}).map(e => e.typeId).sort()};
 },
};
system.afterEvents.scriptEventReceive.subscribe(({id, message}) => {
 if (id !== "probe:run") return;
 try { console.warn("ROOM_RESULT " + JSON.stringify(ops[message](world.getDimension("overworld")))); } catch (e) { console.warn("ROOM_ERROR " + e + e.stack); }
});
`);
    let bds = await BedrockServer.start({world, worldSettings: "preserve", tickingArea: [0, 0, 31, 31]});
    let seen = 0;
    const probe = async (op: string): Promise<any> => {
      bds.console(`scriptevent probe:run ${op}`);
      const results = () => bds.log.filter(l => /ROOM_(RESULT|ERROR)/.test(l));
      await bds.waitForLog(() => results().length > seen, 30_000, op);
      const line = results()[seen++]!;
      expect(line).not.toContain("ROOM_ERROR");
      return JSON.parse(line.split("ROOM_RESULT ")[1]!);
    };
    const cmd = async (command: string) => expect(await bds.exec(command), command).toMatchObject({ok: true});
    try {
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      await waitBedrockTicks(bds, 40);
      for (const load of [...Object.values(loads), {at: booksAt}]) await cmd(`setblock ${power(load)} redstone_block`);
      await waitBedrockTicks(bds, 10);
      const hits = await probe("clicks") as boolean[];
      expect(clicks.map((c, i) => ({...c, hit: hits[i]}))).toEqual(clicks);
      expect(await probe("count")).toBe(6);
      expect(await probe("far")).toEqual({pending: 1});
      bds = await bds.restart();
      seen = 0;
      // The pack logs its initialization only once.
      await waitBedrockTicks(bds, 60);
      // The rooms stay as they were: the power that is still on does not load them again.
      expect(await probe("count")).toBe(6);
      expect(await probe("clicks")).toEqual(hits);
      expect(await probe("far")).toEqual({pending: 1});
      await cmd("tickingarea add 48 0 16 63 0 31 far true");
      let far: any;
      for (let i = 0; i < 40 && (far = await probe("far")).pending; i++) await waitBedrockTicks(bds, 10);
      expect(far).toEqual({pending: 0, item: ["minecraft:apple", 3], entities: ["je2be:interaction", "je2be:interaction", "je2be:marker"]});
      for (const [name, pos] of [["half_lectern", "24 -58 8"], ["half_pot", "22 -58 8"], ["half_loot", "20 -58 8"], ["far_lectern", "56 -58 24"], ...bookPositions.map((pos, page) => [`book_${page}`, pos])]) await cmd(`structure save je2be:${name} ${pos} ${pos} false disk true`);
    } finally { await bds.stop(); }
    const db = join(paths.bedrockServer, "worlds/je2be-test/db");
    const saved = (name: string) => {
      let tag: NbtTag | undefined = readNbt(readSavedStructure(db, `je2be:${name}`), "bedrock").tag;
      for (const key of ["structure", "palette", "default", "block_position_data", "0", "block_entity_data"]) tag = child(tag, key);
      return nbtToPlain(tag!) as Record<string, any>;
    };
    expect([0, 1, 2, 3].map(page => saved(`book_${page}`).page)).toEqual([0, 0, 1, 1]);
    for (const name of ["half_lectern", "far_lectern"]) {
      const lectern = saved(name);
      expect(lectern).toMatchObject({id: "Lectern", hasBook: 1, page: 0, totalPages: 3, book: {Name: "minecraft:written_book", tag: {title: "T", author: "A"}}});
      expect(lectern.book.tag.pages.map((p: {text: string}) => JSON.parse(p.text).rawtext[0].text)).toEqual(["one", "two / three", "four"]);
    }
    expect(saved("half_pot")).toMatchObject({id: "DecoratedPot", item: {Name: "minecraft:stone", Count: 5}});
    expect(saved("half_loot")).toMatchObject({id: "Chest", LootTable: "loot_tables/chests/simple_dungeon.json"});
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 300_000);
