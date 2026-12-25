import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { deserializeStorage, MappingLookup, nbtToPlain, parseSnbt, readNbt, readSnbtCompound, StringReader, writeNbt, type MappingTables, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { TemplateContentReader } from "./template-contents.ts";
import { TemplateStructures } from "./template-structures.ts";

const states = (id: string, values: Record<string, string> = {}) => ({java: {id, states: values}, bedrock: {id, states: values}});
const tables: MappingTables = {
  schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
  blocks: [states("minecraft:barrel"), states("minecraft:chest", {type: "left", facing: "north"})],
  items: ["apple", "stone", "barrier", "written_book", "diamond_sword", "filled_map"].map(id => ({javaId: `minecraft:${id}`, bedrockId: `minecraft:${id}`})),
};
const reader = (dataVersion = 5023) => new TemplateContentReader(new MappingLookup(tables), tables.items, dataVersion);
const tag = (source: string) => parseSnbt(source) as NbtCompound;
const read = (name: string, data: string, {states = {}, version}: {states?: Record<string, string>; version?: number} = {}) => {
  const contents = reader(version), saved = contents.block({pos: [1, 2, 3], name: `minecraft:${name}`, states, nbt: tag(data)});
  return {saved: saved && nbtToPlain(saved) as Record<string, unknown>, ...contents.result()};
};

it("keeps the items, the lock and the table of containers for the runtime (#1067)", () => {
  const {saved, contents, issues} = read("barrel", '{id:"minecraft:barrel",Items:[{Slot:4b,id:"minecraft:apple",count:3}],lock:{items:"minecraft:barrier"}}');
  expect([saved, issues]).toEqual([undefined, []]);
  const [container] = contents.containers;
  expect(container).toMatchObject({pos: [1, 2, 3], lock: {id: "minecraft:barrel"}});
  expect(nbtToPlain(deserializeStorage(container!.items!))).toEqual({Items: [{Slot: 4, id: "minecraft:apple", count: 3}]});
  expect(read("barrel", '{LootTable:"probe:x"}').contents.containers).toEqual([{pos: [1, 2, 3], table: "probe:x"}]);
  // Java empties a container that the template saved without items.
  expect(nbtToPlain(deserializeStorage(read("barrel", "{}").contents.containers[0]!.items!))).toEqual({Items: []});
});

it("leaves Bedrock's own loot tables to Bedrock", () => {
  const {saved, issues} = read("barrel", '{LootTable:"chests/simple_dungeon"}');
  expect([saved, issues]).toEqual([{id: "Barrel", LootTable: "loot_tables/chests/simple_dungeon.json", LootTableSeed: 0}, []]);
});

it("drops only the stacks that Bedrock cannot hold", () => {
  const {contents, issues} = read("barrel", '{Items:[{Slot:0b,id:"minecraft:apple",count:1},{Slot:1b,id:"probe:none",count:1}]}');
  expect(nbtToPlain(deserializeStorage(contents.containers[0]!.items!))).toEqual({Items: [{Slot: 0, id: "minecraft:apple", count: 1}]});
  expect(issues).toEqual([{kind: "lost", reason: expect.stringContaining("probe:none")}]);
});

it("reads items from before 1.20.5", () => {
  const {contents, issues} = read("barrel", '{Items:[{Slot:0b,id:"minecraft:apple",Count:2b}]}', {version: 3465});
  expect(nbtToPlain(deserializeStorage(contents.containers[0]!.items!))).toEqual({Items: [{Slot: 0, id: "minecraft:apple", count: 2}]});
  expect([contents.containers[0]!.json, issues]).toEqual([true, []]);
});

it("keeps the lock of a large chest with the offset of its other half, and reports its items", () => {
  const {contents, issues} = read("chest", '{id:"minecraft:chest",Items:[{Slot:0b,id:"minecraft:apple",count:1}],lock:{items:"minecraft:barrier"}}', {states: {type: "left", facing: "north"}});
  expect(contents.containers).toEqual([{pos: [1, 2, 3], lock: expect.objectContaining({partner: [1, 0, 0]})}]);
  expect(issues).toEqual([{kind: "lost", reason: expect.stringContaining("大きな chest")}]);
});

it("puts the book of a lectern and the item of a pot into the structure", () => {
  const book = read("lectern", '{Page:1,Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:"one"},{raw:{translate:"%s / %s",with:["two","three"]}}]}}}}');
  expect(book.saved).toMatchObject({id: "Lectern", hasBook: 1, page: 0, totalPages: 2});
  expect(JSON.stringify(book.saved)).toContain("two / three");
  const pages = [0, 1, 2, 3].map(page => read("lectern", `{Page:${page},Book:{id:"minecraft:written_book",count:1,components:{"minecraft:written_book_content":{title:{raw:"T"},author:"A",pages:[{raw:"1"},{raw:"2"},{raw:"3"},{raw:"4"}]}}}}`).saved);
  expect(pages).toMatchObject([{page: 0}, {page: 0}, {page: 1}, {page: 1}]);
  const pot = read("decorated_pot", '{item:{id:"minecraft:stone",count:5},sherds:{back:"minecraft:brick"}}');
  expect(pot.saved).toMatchObject({id: "DecoratedPot", item: {Name: "minecraft:stone", Count: 5}});
  expect(pot.issues).toEqual([{kind: "approximated", reason: expect.stringContaining("sherds")}]);
});

it("reports data by what a gimmick can lose, and nothing for empty values", () => {
  const kinds = (name: string, data: string) => read(name, data).issues.map(({kind}) => kind);
  expect(kinds("oak_sign", '{id:"minecraft:sign",is_waxed:0b,front_text:{messages:["","","",""],color:"black"},back_text:{messages:["","","",""]}}')).toEqual([]);
  expect(kinds("oak_sign", '{front_text:{messages:["x","","",""]}}')).toEqual(["lost"]);
  expect(kinds("white_banner", '{patterns:[{color:"red",pattern:"minecraft:stripe_top"}]}')).toEqual(["approximated"]);
  expect(kinds("red_bed", "{}")).toEqual(["approximated"]);
  expect(kinds("command_block", '{Command:"say x"}')).toEqual(["lost"]);
  expect(kinds("comparator", "{OutputSignal:3}")).toEqual([]);
});

it("takes entities without their saved identity, and reports those that a load does not make", () => {
  const contents = reader();
  for (const [pos, data] of [["1.5d,0.0d,2.5d", 'id:"minecraft:marker",Pos:[90d,0d,90d],Rotation:[30f,0f],Tags:["a"],UUID:[I;1,2,3,4]'], ["0.5d,0.5d,0.1d", 'id:"minecraft:item",Item:{id:"minecraft:apple",count:1}'], ["0.5d,0.5d,0.1d", 'id:"minecraft:item",Item:{id:"minecraft:apple",count:1}']]) {
    contents.entity(tag(`{pos:[${pos}],blockPos:[0,0,0],nbt:{${data}}}`));
  }
  const {contents: {entities}, issues} = contents.result();
  expect(entities).toEqual([expect.objectContaining({type: "je2be:marker", pos: {x: 1.5, y: 0, z: 2.5}, rot: {x: 0, y: 30}, tags: ["a"]})]);
  expect(Object.keys(entities[0]!)).not.toContain("uuid");
  expect(issues).toEqual([{kind: "lost", entity: true, reason: expect.stringMatching(/minecraft:item: .*（2 件）$/)}]);
});

it("takes an empty compound for a container that has no saved data", () => {
  const contents = reader();
  contents.block({pos: [0, 0, 0], name: "minecraft:barrel", states: {}});
  expect(contents.result().contents.containers).toHaveLength(1);
});

it("reports what a template of the world loses, unless only LOAD blocks place it (#1067)", () => {
  const world = mkdtempSync(join(tmpdir(), "je2be-template-contents-")), path = "generated/probe/structure/room.nbt";
  try {
    mkdirSync(join(world, "generated/probe/structure"), {recursive: true});
    const room = '{DataVersion:5023,size:[1,1,1],palette:[{id:"minecraft:barrel"}],blocks:[{pos:[0,0,0],state:0,nbt:{id:"minecraft:barrel",Items:[{Slot:0b,id:"minecraft:apple",count:1}]}}],entities:[]}';
    writeFileSync(join(world, path), gzipSync(writeNbt({name: "", tag: readSnbtCompound(new StringReader(room))}, "java")));
    const templates = new TemplateStructures(new MappingLookup(tables), tables.items);
    templates.addGenerated(world, [{namespace: "probe", directory: "generated/probe/structure", files: ["room.nbt"]}]);
    const partial = [{path, id: "probe:room", kind: "partial", reason: expect.stringContaining("minecraft:barrel 1 件")}];
    const contents = (restores: boolean) => templates.contents({restores, withEntities: true, tables: new Set()}).contents.map(([id]) => id);
    expect(templates.generatedIssues).toEqual(partial);
    expect([contents(false), templates.generatedIssues]).toEqual([[], partial]);
    expect([contents(true), templates.generatedIssues]).toEqual([["probe:room"], []]);
    expect(templates.rewrite({id: "probe:room", position: "~ ~ ~", rotation: "none", mirror: "none"})).toHaveProperty("command");
    expect(templates.generatedIssues).toEqual(partial);
  } finally { rmSync(world, {recursive: true, force: true}); }
});

it("keeps the facing of floor buttons apart from the structure, which Bedrock shares otherwise (#1341)", () => {
  const world = mkdtempSync(join(tmpdir(), "je2be-template-facing-")), directory = "generated/probe/structure";
  try {
    mkdirSync(join(world, directory), {recursive: true});
    for (const facing of ["north", "east"]) writeFileSync(join(world, directory, `${facing}.nbt`), gzipSync(writeNbt({name: "", tag: readSnbtCompound(new StringReader(
      `{DataVersion:5023,size:[2,1,1],palette:[{id:"minecraft:stone_button",properties:{face:"floor",facing:"${facing}"}}],blocks:[{pos:[1,0,0],state:0}],entities:[]}`))}, "java")));
    const button = (facing: string) => ({java: {id: "minecraft:stone_button", states: {face: "floor", facing}}, bedrock: {id: "minecraft:stone_button", states: {facing_direction: 1}}});
    const templates = new TemplateStructures(new MappingLookup({...tables, blocks: [button("north"), button("east")]}), tables.items);
    templates.addGenerated(world, [{namespace: "probe", directory, files: ["north.nbt", "east.nbt"]}]);
    for (const facing of ["north", "east"]) expect(templates.rewrite({id: `probe:${facing}`, position: "~ ~ ~", rotation: "none", mirror: "none"})).toHaveProperty("command");
    const kept = templates.facings(new Set(["minecraft:stone_button"]));
    expect(kept.map(([, ...rest]) => rest)).toEqual([[[2, 1, 1], [1, 0, 0, 0]], [[2, 1, 1], [1, 0, 0, 3]]]);
    expect(new Set(kept.map(([id]) => id)).size).toBe(2);
    expect(templates.facings(new Set(["minecraft:lever"]))).toEqual([]);
  } finally { rmSync(world, {recursive: true, force: true}); }
});

it("keeps the variant, facing and tags of paintings and reports what Bedrock cannot keep (#1181)", () => {
  const contents = reader();
  const painting = (pos: string, nbt: string) => contents.entity(tag(`{pos:[${pos}],blockPos:[0,0,0],nbt:{id:"minecraft:painting",block_pos:[I;100,-50,100],Pos:[100.5d,-49.5d,100.03125d],${nbt}}}`));
  painting("0.5d,1.5d,1.03125d", 'variant:"minecraft:alban",facing:0b,Tags:["art","k.a"],Invulnerable:1b');
  painting("1.96875d,2.0d,4.5d", 'variant:"minecraft:graham",facing:1b');
  painting("0.5d,1.5d,1.03125d", 'variant:"probe:custom",facing:0b');
  painting("0.5d,1.5d,1.03125d", 'Motive:"minecraft:kebab",Facing:2b,CustomName:\'"x"\'');
  const {contents: {paintings, entities}, issues} = contents.result();
  expect(entities).toEqual([]);
  expect(paintings).toEqual([
    {pos: [0.5, 1.5, 1.03125], variant: "minecraft:alban", facing: 0, tags: ["art", "k.a"]},
    {pos: [1.96875, 2, 4.5], variant: "minecraft:graham", facing: 1, tags: []},
    {pos: [0.5, 1.5, 1.03125], variant: "minecraft:kebab", facing: 2, tags: []},
  ]);
  expect(issues.map(({kind, reason}) => [kind, reason]).sort()).toEqual([
    ["approximated", "minecraft:painting の CustomName（1 件）"],
    ["approximated", "minecraft:painting の Invulnerable: BE の絵画は体力を持たず、壊されるのを止められない（1 件）"],
    ["lost", "minecraft:painting: BE にない絵柄 probe:custom（1 件）"],
  ]);
});

/** The blocks of a `.mcstructure` with their block entities, by position. */
function structureBlocks(bytes: Uint8Array): Record<string, {name: string; states: Record<string, unknown>; entity?: Record<string, any>}> {
  const root = nbtToPlain(readNbt(bytes, "bedrock").tag) as any, [, sy, sz] = root.size as number[];
  const {block_palette: palette, block_position_data: data} = root.structure.palette.default;
  return Object.fromEntries((root.structure.block_indices[0] as number[]).flatMap((index, i) => index < 0 ? [] : [[
    [Math.floor(i / (sy! * sz!)), Math.floor(i / sz!) % sy!, i % sz!].join(" "),
    {name: palette[index].name, states: palette[index].states, ...(data[i] && {entity: data[i].block_entity_data})},
  ]]));
}

it("shows the item of a frame in the place of another block with a display (#1203)", () => {
  const contents = reader();
  const frame = (pos: string, nbt: string) => contents.entity(tag(`{pos:[${pos}],blockPos:[0,0,0],nbt:{id:"minecraft:item_frame",Tags:["room"],Fixed:1b,${nbt}}}`));
  frame("0.5d,0.5d,0.96875d", 'Facing:2b,ItemRotation:1b,Item:{id:"minecraft:gold_block",count:1}');
  frame("0.5d,0.5d,0.96875d", 'Facing:2b,Item:{id:"minecraft:gold_block",count:1}');
  frame("0.5d,0.03125d,0.5d", 'Facing:1b,Item:{id:"minecraft:emerald_block",count:1}');
  frame("1.03125d,0.5d,0.5d", 'Facing:5b,Item:{id:"minecraft:apple",count:1}');
  frame("1.5d,0.03125d,0.5d", 'Facing:1b,Item:{id:"minecraft:apple",count:1}');
  frame("1.5d,0.5d,0.96875d", "Facing:2b");
  expect(contents.frameBlocks([2, 1, 1], new Map([["0 0 0", "minecraft:lever"], ["1 0 0", "minecraft:oak_wall_sign"]]))).toEqual([]);
  const {contents: {entities}, issues} = contents.result();
  const scale = (encoded: string) => (nbtToPlain(deserializeStorage(encoded)) as any).transformation.scale;
  expect(entities.map(({type, pos, rot, tags, frame, displayNbt}) => [type, Object.values(pos), rot.y, tags, frame, scale(displayNbt!)])).toEqual([
    ["je2be:item_display", [0.5, 0.5, 0.96875], 180, ["room"], true, [0.75, 0.75, 0.125]],
    ["je2be:item_display", [0.5, 0.03125, 0.5], 0, ["room"], true, [0.75, 0.125, 0.75]],
    ["je2be:item_display", [1.03125, 0.5, 0.5], 270, ["room"], true, [0.75, 0.75, 1]],
  ]);
  expect(issues.map(({kind, reason}) => [kind, reason]).sort()).toEqual([
    ["approximated", "minecraft:item_frame の ItemRotation: 表示エンティティの板では回さない（1 件）"],
    ["approximated", expect.stringContaining("minecraft:lever と同じブロックにあり、中の minecraft:emerald_block だけを")],
    ["approximated", expect.stringContaining("minecraft:lever と同じブロックにあり、中の minecraft:gold_block だけを")],
    ["approximated", expect.stringContaining("minecraft:oak_wall_sign と同じブロックにあり、中の minecraft:apple だけを")],
    ["lost", "minecraft:item_frame: 1 ブロックの同じ面に複数の額縁があり、BE では 1 個だけ表示する（1 件）"],
    ["lost", "minecraft:item_frame: minecraft:oak_wall_sign と同じブロックにあり、BE では置けない。中の minecraft:apple は表示エンティティでも描けない（1 件）"],
    ["lost", "minecraft:item_frame: minecraft:oak_wall_sign と同じブロックにあり、BE では置けない（1 件）"],
  ]);
});

it("puts the frames of a template into its structure as blocks, with structures without them and for mirrored loads (#1196)", () => {
  const world = mkdtempSync(join(tmpdir(), "je2be-template-frames-"));
  try {
    mkdirSync(join(world, "generated/probe/structure"), {recursive: true});
    const frame = (pos: number[], data: string, type = "item_frame") =>
      `{pos:[${pos.map(n => n + "d")}],blockPos:[${pos.map(Math.floor)}],nbt:{id:"minecraft:${type}",block_pos:[I;1,2,3],Pos:[1d,2d,3d],${data}}}`;
    const room = `{DataVersion:5023,size:[4,2,2],palette:[{Name:"minecraft:stone"},{Name:"minecraft:air"},{Name:"minecraft:barrel"}],
      blocks:[{pos:[0,0,0],state:0},{pos:[1,0,1],state:1},{pos:[3,0,1],state:2,nbt:{id:"minecraft:barrel"}}],entities:[${[
      frame([0.5, 0.5, 1.03125], 'Facing:3b,ItemRotation:3b,Tags:["room"],Fixed:1b,Invisible:1b,Item:{id:"minecraft:apple",count:2,components:{"minecraft:custom_name":"Key","minecraft:custom_data":{k:1b}}}'),
      frame([1.96875, 0.5, 1.5], "Facing:4b,ItemRotation:2b", "glow_item_frame"),
      frame([0.5, 1.03125, 0.5], 'Facing:1b,ItemRotation:4b,Item:{id:"minecraft:diamond_sword",count:1,components:{"minecraft:damage":5,"minecraft:custom_data":{k:1b}}}'),
      frame([0.5, 0.5, 1.03125], "Facing:3b"),
      frame([3.5, 0.5, 1.03125], "Facing:3b"),
      frame([2.5, 1.5, 0.5], 'Facing:2b,Item:{id:"minecraft:filled_map",count:1,components:{"minecraft:map_id":3}}'),
    ]}]}`;
    writeFileSync(join(world, "generated/probe/structure/room.nbt"), gzipSync(writeNbt({name: "", tag: readSnbtCompound(new StringReader(room))}, "java")));
    const templates = new TemplateStructures(new MappingLookup({...tables, blocks: [...tables.blocks, states("minecraft:stone"), states("minecraft:air")]}), tables.items);
    templates.addGenerated(world, [{namespace: "probe", directory: "generated/probe/structure", files: ["room.nbt"]}]);
    // place template puts the frames that the structure holds, but not the two that Bedrock cannot place.
    expect(templates.generatedIssues.map(({reason}) => reason)).toEqual(["構造物内エンティティ 2 件は未対応: minecraft:item_frame 2 件", "ブロックエンティティの NBT は未対応: minecraft:barrel 1 件"]);
    const {contents: [[id, contents]], issues} = templates.contents({restores: true, withEntities: true, tables: new Set()}) as any;
    expect(id).toBe("probe:room");
    expect(contents.frames).toEqual({withoutFrames: expect.stringMatching(/^je2be:template_/), mirrored: expect.stringMatching(/^je2be:template_/)});
    const blocks = structureBlocks(templates.assets.get("probe:room")!);
    expect(Object.keys(blocks).sort()).toEqual(["0 0 0", "0 0 1", "0 1 0", "1 0 1", "2 1 0", "3 0 1"]);
    expect(blocks["0 0 1"]).toEqual({name: "minecraft:frame", states: {facing_direction: 3, item_frame_map_bit: 0, item_frame_photo_bit: 0}, entity: {
      id: "ItemFrame", ItemDropChance: 1, ItemRotation: 135, x: 0, y: 0, z: 1,
      Item: {Name: "minecraft:apple", Count: 1, Damage: 0, WasPickedUp: 0, tag: {display: {Name: "Key", Lore: [expect.any(String)]}}},
    }});
    expect(blocks["1 0 1"]).toMatchObject({name: "minecraft:glow_frame", states: {facing_direction: 4}, entity: {id: "GlowItemFrame"}});
    expect(blocks["1 0 1"]!.entity).not.toHaveProperty("Item");
    expect(blocks["0 1 0"]).toMatchObject({name: "minecraft:frame", states: {facing_direction: 1}, entity: {ItemRotation: 180, Item: {Name: "minecraft:diamond_sword", tag: {Damage: 5}}}});
    expect(blocks["0 1 0"]!.entity!.Item.tag).not.toHaveProperty("display");
    // The map frame is placed empty.
    expect(blocks["2 1 0"]).toMatchObject({name: "minecraft:frame", states: {facing_direction: 2}});
    expect(blocks["2 1 0"]!.entity).not.toHaveProperty("Item");
    const mirrored = structureBlocks(templates.assets.get(contents.frames.mirrored)!);
    expect([mirrored["0 0 1"]!.entity!.ItemRotation, mirrored["0 1 0"]!.entity!.ItemRotation]).toEqual([-135, -180]);
    expect(templates.rewrite({id: "probe:room", position: "~ ~ ~", rotation: "none", mirror: "left_right"})).toEqual({command: expect.stringContaining(`structure load ${contents.frames.mirrored} `)});
    expect(templates.rewrite({id: "probe:room", position: "~ ~ ~", rotation: "none", mirror: "none"})).toEqual({command: expect.stringContaining("structure load probe:room ")});
    const without = structureBlocks(templates.assets.get(contents.frames.withoutFrames)!);
    expect(Object.fromEntries(Object.entries(without).map(([pos, {name}]) => [pos, name]))).toEqual({"0 0 0": "minecraft:stone", "1 0 1": "minecraft:air", "3 0 1": "minecraft:barrel"});
    expect(issues.map(({kind, reason}: {kind: string; reason: string}) => [kind, reason]).sort()).toEqual([
      ["approximated", "minecraft:item_frame の Fixed: BE の額縁は固定できず、プレイヤーが壊したりアイテムを回したりできる（1 件）"],
      ["approximated", "minecraft:item_frame の Invisible: BE の額縁は見えなくできない（1 件）"],
      ["approximated", "minecraft:item_frame の Tags: BE の額縁はブロックでタグを持たず、tag= で選べない（1 件）"],
      ["lost", "minecraft:item_frame の中の minecraft:diamond_sword: 1 個しか重ねられないアイテムの成分（custom_data など）は構造物の額縁では復元しない（1 件）"],
      ["lost", "minecraft:item_frame の中の minecraft:filled_map: アイテムのコンポーネント minecraft:map_id をこの値で再現できない（1 件）"],
      ["lost", "minecraft:item_frame: 1 ブロックに複数の額縁があり、BE では 1 個だけ置く（1 件）"],
      ["lost", "minecraft:item_frame: minecraft:barrel と同じブロックにあり、BE では置けない（1 件）"],
    ]);
    // Without LOAD blocks that place entities, only the structures stay.
    const quiet = templates.contents({restores: true, withEntities: false, tables: new Set()});
    expect(quiet.contents).toEqual([["probe:room", expect.objectContaining({frames: contents.frames})]]);
    expect(quiet.issues).toEqual([]);
  } finally { rmSync(world, {recursive: true, force: true}); }
});
