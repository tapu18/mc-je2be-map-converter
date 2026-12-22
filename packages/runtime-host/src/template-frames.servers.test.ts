import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { BedrockServer, JavaServer, paths, rewriteResources, waitBedrockTicks } from "@je2be/bridge";
import { collectWarnings, convertWorld, INIT_LOG_MARK } from "@je2be/converter";
import { nbtToPlain, readNbt, readSnbtCompound, StringReader, writeNbt } from "@je2be/core";
import { readSavedStructure } from "../../bridge/src/saved-structure.ts";
import { JavaWorld } from "../../converter/src/java-world.ts";

// #1196: the item frames of a template that LOAD structure blocks place with every rotation and mirror, a load that ignores
// entities, and later loads over the frames, in Java 26.3 and in the converted world on BDS.
// The frames are those of poc/item-frame, around one stone. The template is a world template, as in the map of #901.
// #1203: two more frames share their blocks with a lever and a sign, which Bedrock's frame block cannot. Displays show their
// items, and a simulated player uses the lever and the sign. Only that player needs the Beta APIs.
const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as {chunker: {version: string}};
const chunkerJar = join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`);
type Point = [number, number, number];
const frames: {pos: Point; facing: number; glow: boolean; item?: string; components?: string; rotation: number; more?: string}[] = [
  {pos: [3, 1, 2], facing: 0, glow: false, item: "diamond", rotation: 1, more: ",Fixed:1b"},
  {pos: [3, 3, 2], facing: 1, glow: true, item: "emerald", rotation: 2},
  {pos: [3, 2, 1], facing: 2, glow: false, item: "gold_ingot", rotation: 3, more: ",Invisible:1b"},
  {pos: [3, 2, 3], facing: 3, glow: false, item: "clock", components: '{"minecraft:custom_name":"Hint"}', rotation: 5},
  {pos: [2, 2, 2], facing: 4, glow: true, item: "gold_block", rotation: 6},
  {pos: [4, 2, 2], facing: 5, glow: false, rotation: 0},
];
const toSupport = [[0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 0, 0], [-1, 0, 0]] as const;
const entity = ({pos, facing, glow, item, components, rotation, more = ""}: typeof frames[number]) => {
  const at = pos.map((n, i) => n + 0.5 + toSupport[facing]![i]! * 15 / 32);
  const stack = item ? `,Item:{id:"minecraft:${item}",count:1${components ? `,components:${components}` : ""}}` : "";
  return `{pos:[${at.map(n => n + "d")}],blockPos:[${pos}],nbt:{id:"minecraft:${glow ? "glow_item_frame" : "item_frame"}",Facing:${facing}b,ItemRotation:${rotation}b,block_pos:[I;${pos}],Tags:["frame"]${stack}${more}}}`;
};
/** The lever hangs on the wall behind its frame, and the sign on the block to its east, as in the map. */
const shared: typeof frames = [
  {pos: [1, 0, 3], facing: 2, glow: false, item: "gold_block", rotation: 0, more: ",Fixed:1b"},
  {pos: [4, 0, 3], facing: 2, glow: false, item: "emerald_block", rotation: 0, more: ",Fixed:1b"},
];
const room = `{DataVersion:5023,size:[6,4,5],palette:[{Name:"minecraft:stone"},{Name:"minecraft:lever",Properties:{face:"wall",facing:"north",powered:"false"}},
  {Name:"minecraft:acacia_wall_sign",Properties:{facing:"west",waterlogged:"false"}}],blocks:[{pos:[3,2,2],state:0},{pos:[1,0,4],state:0},{pos:[4,0,4],state:0},
  {pos:[5,0,3],state:0},{pos:[1,0,3],state:1},{pos:[4,0,3],state:2}],entities:[${[...frames, ...shared].map(entity)}]}`;
const airBlocks = Array.from({length: 120}, (_, i) => [Math.floor(i / 20), Math.floor(i / 5) % 4, i % 5]).map(pos => `{pos:[${pos}],state:${pos.join() === "3,2,2" ? 0 : 1}}`);
const air = `{DataVersion:5023,size:[6,4,5],palette:[{Name:"minecraft:stone"},{Name:"minecraft:air"}],blocks:[${airBlocks}],entities:[]}`;
const rotations = ["NONE", "CLOCKWISE_90", "CLOCKWISE_180", "COUNTERCLOCKWISE_90"], mirrors = ["NONE", "LEFT_RIGHT", "FRONT_BACK"];
const cases = rotations.flatMap((rotation, i) => mirrors.map((mirror, j) => ({rotation, mirror, at: [8 + i * 16, -50, 8 + j * 16] as Point})));
/** Rooms for later loads: again without a kill, after a kill as the maps do, air without and after a kill. `ignored` ignores entities. */
const covers = {ignored: [8, -50, 56], again: [24, -50, 56], killed: [40, -50, 56], air: [56, -50, 56], killedAir: [72, -50, 56]} satisfies Record<string, Point>;
/** A second LOAD block that places the air room over the room of the first. */
const airLoad = ([x, y, z]: Point): Point => [x, y, z - 2];
const loadBlock = (name: string, {rotation = "NONE", mirror = "NONE", posZ = 0, ignore = false} = {}) =>
  `structure_block[mode=load]{mode:"LOAD",name:"${name}",posX:0,posY:1,posZ:${posZ},sizeX:6,sizeY:4,sizeZ:5,rotation:"${rotation}",mirror:"${mirror}",ignoreEntities:${ignore ? 1 : 0}b}`;
const above = ([x, y, z]: Point) => `${x} ${y + 1} ${z}`;
const inRoom = ([x, y, z]: Point) => `x=${x},y=${y + 1},z=${z},dx=5,dy=3,dz=4`;
/** Items that fall stay near the room. */
const nearRoom = ([x, y, z]: Point) => `x=${x - 2},y=${y - 3},z=${z - 2},dx=9,dy=9,dz=8`;

/** One frame as both editions can tell it. `rotation` is Java's `ItemRotation`. */
interface Frame { pos: string; glow: boolean; facing: number; item?: string; name?: string; rotation?: number }
const sorted = (list: Frame[]) => list.sort((a, b) => a.pos.localeCompare(b.pos));
const near = (pos: string, [x, , z]: Point) => { const [px, , pz] = pos.split(" ").map(Number); return Math.abs(px! - x) <= 7 && Math.abs(pz! - z) <= 7; };

/** The item of a frame that shares its block, as a frame in Java and a display in Bedrock. */
interface Shown { item: string; pos: number[]; tags: string[] }

/** Reads the displays, whose models only the pack knows, and uses the lever and the sign of the first room as a player. */
function addProbe(pack: string): void {
  const file = join(pack, "manifest.json"), manifest = JSON.parse(readFileSync(file, "utf8"));
  manifest.modules[0].entry = "scripts/probe.js";
  manifest.dependencies.push({module_name: "@minecraft/server-gametest", version: "1.0.0-beta"});
  writeFileSync(file, JSON.stringify(manifest));
  writeFileSync(join(pack, "scripts/probe.js"), `
import "./main.js";
import { Direction, GameMode, ItemStack, system, world } from "@minecraft/server";
import { spawnSimulatedPlayer } from "@minecraft/server-gametest";
const ops = {
 displays: dim => dim.getEntities({type: "je2be:item_display"}).map(e => ({model: e.getProperty("je2be:display_model"), pos: [e.location.x, e.location.y, e.location.z], tags: e.getTags()})),
 use: async dim => {
  const [x, y, z] = ${JSON.stringify(cases[0]!.at)}, lever = {x: x + 1, y: y + 1, z: z + 3}, sign = {x: x + 4, y: y + 1, z: z + 3};
  const player = spawnSimulatedPlayer({dimension: dim, x: x + 2, y: y + 1, z: z + 0.5}, "FrameBot", GameMode.Survival), used = [];
  world.afterEvents.playerInteractWithBlock.subscribe(e => used.push(e.block.typeId));
  await system.waitTicks(10);
  const open = () => dim.getBlock(lever).permutation.getState("open_bit"), states = [open()];
  const aim = ({x, y, z}, dx) => {
   const from = {x: x + dx, y: y + 0.5, z: z - 0.5}, south = {x: 0, y: 0, z: 1};
   return {block: dim.getBlockFromRay(from, south, {maxDistance: 3})?.block.typeId, entities: dim.getEntitiesFromRay(from, south, {maxDistance: 3}).filter(({entity}) => entity.typeId !== "minecraft:player").length};
  };
  const aims = [aim(lever, 0.5), aim(sign, 0.95)];
  for (let i = 0; i < 2; i++) {
   player.useItemOnBlock(new ItemStack("minecraft:stick"), lever, Direction.North, {x: 0.5, y: 0.5, z: 0.8});
   await system.waitTicks(10);
   states.push(open());
  }
  player.useItemOnBlock(new ItemStack("minecraft:stick"), sign, Direction.West, {x: 0.9, y: 0.5, z: 0.5});
  await system.waitTicks(10);
  player.disconnect();
  return {states, aims, used};
 },
};
system.afterEvents.scriptEventReceive.subscribe(async ({id, message}) => {
 if (id !== "probe:run") return;
 try { console.warn("FRAME_RESULT " + message + " " + JSON.stringify(await ops[message](world.getDimension("overworld")))); } catch (e) { console.warn("FRAME_RESULT " + message + " " + JSON.stringify(e + e.stack)); }
});
`);
}
async function probe(bds: BedrockServer, op: "displays" | "use"): Promise<unknown> {
  const mark = `FRAME_RESULT ${op} `;
  bds.console(`scriptevent probe:run ${op}`);
  return JSON.parse((await bds.waitForLog(line => line.includes(mark), 30_000, op)).split(mark)[1]!);
}

function bedrockFrames(db: string, name: string, [x0, y0, z0]: Point): Frame[] {
  const root = nbtToPlain(readNbt(readSavedStructure(db, name), "bedrock").tag) as any, [, sy, sz] = root.size as number[];
  const {block_palette: palette, block_position_data: data} = root.structure.palette.default;
  return (root.structure.block_indices[0] as number[]).flatMap((index, i): Frame[] => {
    const block = palette[index];
    if (!block || !/frame$/.test(block.name)) return [];
    const entity = data[i]?.block_entity_data ?? {}, item = entity.Item;
    return [{
      pos: [x0 + Math.floor(i / (sy! * sz!)), y0 + Math.floor(i / sz!) % sy!, z0 + i % sz!].join(" "), glow: block.name === "minecraft:glow_frame", facing: block.states.facing_direction,
      ...(item && {item: item.Name.slice("minecraft:".length), rotation: ((entity.ItemRotation / 45) % 8 + 8) % 8, ...(item.tag?.display?.Name && {name: item.tag.display.Name})}),
    }];
  });
}

it("places the frames of rotated and mirrored templates as Java does and drops nothing when a later load covers them", async () => {
  const work = mkdtempSync(join(tmpdir(), "je2be-load-frames-"));
  try {
    const source = join(work, "java"), world = join(work, "bedrock");
    let javaFrames: Frame[], javaShared: Shown[];
    const javaCovers: Record<string, {frames: string; items: string}> = {};
    const java = await JavaServer.start({forceload: [0, 0, 79, 79]});
    try {
      const generated = join(java.worldDirectory, "generated/probe/structure");
      mkdirSync(generated, {recursive: true});
      for (const [name, template] of [["room", room], ["air", air]]) writeFileSync(join(generated, `${name}.nbt`), gzipSync(writeNbt({name: "", tag: readSnbtCompound(new StringReader(template))}, "java")));
      await java.exec("tick freeze");
      const set = async (pos: Point, block: string) => expect(await java.exec(`setblock ${pos.join(" ")} ${block}`)).toContain("Changed the block");
      for (const {rotation, mirror, at} of cases) await set(at, loadBlock("probe:room", {rotation, mirror}));
      await set(covers.ignored, loadBlock("probe:room", {ignore: true}));
      for (const at of [covers.again, covers.killed, covers.air, covers.killedAir]) await set(at, loadBlock("probe:room"));
      for (const at of [covers.air, covers.killedAir]) await set(airLoad(at), loadBlock("probe:air", {posZ: 2}));
      // The converted world is the one before any room was loaded.
      await java.dump({});
      cpSync(java.worldDirectory, source, {recursive: true});
      await java.exec("tick unfreeze");
      for (const at of [...cases.map(({at}) => at), ...Object.values(covers)]) await java.exec(`setblock ${above(at)} redstone_block`);
      for (const at of [covers.again, covers.killed]) await java.exec(`setblock ${above(at)} air`);
      for (const at of [covers.killed, covers.killedAir]) expect(await java.exec(`kill @e[tag=frame,${inRoom(at)}]`)).toBe("Killed 8 entities");
      for (const at of [covers.again, covers.killed]) await java.exec(`setblock ${above(at)} redstone_block`);
      for (const at of [covers.air, covers.killedAir]) await java.exec(`setblock ${above(airLoad(at))} redstone_block`);
      await new Promise(resolve => setTimeout(resolve, 3000));
      for (const [name, at] of Object.entries(covers)) javaCovers[name] = {
        frames: await java.exec(`execute if entity @e[tag=frame,${inRoom(at)}]`), items: await java.exec(`execute if entity @e[type=item,${nearRoom(at)}]`),
      };
      await java.dump({});
      const saved = [...new JavaWorld(java.worldDirectory).entities("minecraft:overworld", false)].map(e => nbtToPlain(e) as any).filter(e => String(e.id).endsWith("item_frame"));
      const isShared = (e: any) => shared.some(({item}) => e.Item?.id === `minecraft:${item}`) && e.id === "minecraft:item_frame";
      javaShared = saved.filter(isShared).map(e => ({item: e.Item.id.slice("minecraft:".length), pos: e.Pos, tags: e.Tags}));
      javaFrames = saved.filter(e => !isShared(e)).map(e => ({
          pos: (e.Pos as number[]).map(Math.floor).join(" "), glow: e.id === "minecraft:glow_item_frame", facing: e.Facing,
          ...(e.Item && {item: e.Item.id.slice("minecraft:".length), rotation: e.ItemRotation ?? 0, ...(e.Item.components?.["minecraft:custom_name"] && {name: e.Item.components["minecraft:custom_name"]})}),
        }));
    } finally { await java.stop(); }
    // Of the 8 frames, 2 share a block. Java keeps the old frames under a later load: twice as many after the same room, and all of them under the air.
    expect(javaCovers).toEqual({
      ignored: {frames: "Test failed", items: "Test failed"}, again: {frames: "Test passed. Count: 16", items: "Test failed"},
      killed: {frames: "Test passed. Count: 8", items: "Test failed"}, air: {frames: "Test passed. Count: 8", items: "Test failed"},
      killedAir: {frames: "Test failed", items: "Test failed"},
    });

    const report = convertWorld(source, world, {java: paths.java, chunkerJar, rewrite: await rewriteResources()});
    const warnings = collectWarnings(report).filter(w => w.code.startsWith("LOAD_") || w.code.startsWith("WORLD_STRUCTURE"));
    expect(warnings.map(w => [w.code, w.detail]).sort()).toEqual([
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:glow_item_frame の Tags")],
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:item_frame の Fixed")],
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:item_frame の Invisible")],
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:item_frame の Tags")],
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:item_frame: minecraft:acacia_wall_sign と同じブロックにあり、中の minecraft:emerald_block だけを")],
      ["LOAD_CONTENTS_APPROXIMATED", expect.stringContaining("minecraft:item_frame: minecraft:lever と同じブロックにあり、中の minecraft:gold_block だけを")],
    ]);
    addProbe(join(world, "behavior_packs/je2be_init"));
    const {textures} = JSON.parse(readFileSync(join(world, "resource_packs/je2be_display/entity/item_display.entity.json"), "utf8"))["minecraft:client_entity"].description;

    const bdsCovers: Record<string, {frames: number; items: number}> = {};
    let items: number, displays: Shown[], use: unknown;
    const bds = await BedrockServer.start({world, worldSettings: "preserve", betaApis: true, tickingArea: [0, 0, 79, 79]});
    try {
      const cmd = async (command: string) => expect(await bds.exec(command), command).toMatchObject({ok: true});
      await bds.waitForLog(line => line.includes(INIT_LOG_MARK), 30_000, "init pack");
      await waitBedrockTicks(bds, 40);
      for (const at of [...cases.map(({at}) => at), ...Object.values(covers)]) await cmd(`setblock ${above(at)} redstone_block`);
      await waitBedrockTicks(bds, 20);
      for (const at of [covers.again, covers.killed]) await cmd(`setblock ${above(at)} air`);
      use = await probe(bds, "use");
      // Bedrock has no frame entities to kill but the displays; the next load replaces the blocks.
      for (const [x, y, z] of [covers.killed, covers.killedAir]) await cmd(`execute positioned ${x} ${y + 1} ${z} align xyz run kill @e[dx=5,dy=3,dz=4,tag=frame]`);
      for (const at of [covers.again, covers.killed]) await cmd(`setblock ${above(at)} redstone_block`);
      for (const at of [covers.air, covers.killedAir]) await cmd(`setblock ${above(airLoad(at))} redstone_block`);
      await waitBedrockTicks(bds, 60);
      const found = await bds.request<unknown[]>("entities", {query: {type: "minecraft:item"}});
      expect(found.ok).toBe(true);
      items = found.result!.length;
      displays = (await probe(bds, "displays") as {model: number; pos: number[]; tags: string[]}[]).map(({model, pos, tags}) => ({item: String(textures[`model_${model}`]).replace("textures/blocks/", ""), pos, tags}));
      for (const [name, at] of [...cases.map(({rotation, mirror, at}) => [`${rotation}_${mirror}`, at] as const), ...Object.entries(covers)]) {
        await cmd(`structure save je2be:frames_${name.toLowerCase()} ${at[0] - 7} ${at[1]} ${at[2] - 7} ${at[0] + 7} ${at[1] + 5} ${at[2] + 7} false disk true`);
      }
    } finally { await bds.stop(); }
    const db = join(paths.bedrockServer, "worlds/je2be-test/db");
    const saved = (name: string, at: Point) => bedrockFrames(db, `je2be:frames_${name.toLowerCase()}`, [at[0] - 7, at[1], at[2] - 7]);
    for (const name of Object.keys(covers) as (keyof typeof covers)[]) bdsCovers[name] = {frames: saved(name, covers[name]).length, items: 0};
    expect(items!).toBe(0);
    // Two rooms differ: Bedrock holds one frame in a block, and its air replaces the frames that Java keeps.
    expect(bdsCovers).toEqual({
      ignored: {frames: 0, items: 0}, again: {frames: 6, items: 0}, killed: {frames: 6, items: 0}, air: {frames: 0, items: 0}, killedAir: {frames: 0, items: 0},
    });
    expect(use).toEqual({states: [false, true, false], aims: [{block: "minecraft:lever", entities: 0}, {block: "minecraft:acacia_wall_sign", entities: 0}],
      used: ["minecraft:lever", "minecraft:lever", "minecraft:acacia_wall_sign"]});
    // The displays stay under the air as Java's frames do, and `kill` removes them. A room loaded again shows each frame once.
    const shownAt = (list: Shown[], at: Point) => list.filter(({pos}) => near(pos.join(" "), at)).map(({item, pos, tags}) => `${item} ${pos.map(n => n.toFixed(3)).join(" ")} ${tags.join()}`).sort();
    for (const [name, at] of Object.entries(covers)) expect(shownAt(displays!, at), name).toEqual([...new Set(shownAt(javaShared!, at))]);
    expect(Object.values(covers).map(at => shownAt(displays!, at).length)).toEqual([0, 2, 2, 2, 0]);
    for (const {rotation, mirror, at} of cases) {
      const label = `${rotation} ${mirror}`, javaRoom = sorted(javaFrames!.filter(f => near(f.pos, at))), bedrockRoom = sorted(saved(`${rotation}_${mirror}`, at));
      expect(javaRoom, label).toHaveLength(6);
      // With a quarter turn and a mirror, Java turns the facing and mirrors the position in the other order, so its frames on
      // the sides of the stone face it. Bedrock keeps every frame facing away from the stone.
      const swapped = /90/.test(rotation) && mirror !== "NONE";
      const facing = (f: Frame) => swapped && f.facing >= 2 ? f.facing ^ 1 : f.facing;
      expect(bedrockRoom, label).toEqual(javaRoom.map(f => ({...f, facing: facing(f)})));
      // Those Java frames are at the other side of their block, too. The displays stay at the wall.
      const other = (line: string) => line.replace(/\.(031|969)/, (_, side: string) => side === "031" ? ".969" : ".031");
      const javaShown = shownAt(javaShared!, at);
      expect(javaShown, label).toHaveLength(2);
      expect(shownAt(displays!, at), label).toEqual(swapped ? javaShown.map(other) : javaShown);
    }
  } finally { rmSync(work, {recursive: true, force: true}); }
}, 400_000);
