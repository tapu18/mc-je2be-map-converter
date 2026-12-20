import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { deserializeStorage, MappingLookup, nbtToPlain, parseSnbt, readSnbtCompound, StringReader, writeNbt, type MappingTables, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { TemplateContentReader } from "./template-contents.ts";
import { TemplateStructures } from "./template-structures.ts";

const states = (id: string, values: Record<string, string> = {}) => ({java: {id, states: values}, bedrock: {id, states: values}});
const tables: MappingTables = {
  schemaVersion: 1, source: {repository: "", revision: "", javaVersion: "", bedrockVersion: "", sha256: {}},
  blocks: [states("minecraft:barrel"), states("minecraft:chest", {type: "left", facing: "north"})],
  items: ["apple", "stone", "barrier", "written_book"].map(id => ({javaId: `minecraft:${id}`, bedrockId: `minecraft:${id}`})),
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
  expect(book.saved).toMatchObject({id: "Lectern", hasBook: 1, page: 1, totalPages: 2});
  expect(JSON.stringify(book.saved)).toContain("two / three");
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
  for (const [pos, data] of [["1.5d,0.0d,2.5d", 'id:"minecraft:marker",Pos:[90d,0d,90d],Rotation:[30f,0f],Tags:["a"],UUID:[I;1,2,3,4]'], ["0.5d,0.5d,0.1d", 'id:"minecraft:item_frame"'], ["0.5d,0.5d,0.1d", 'id:"minecraft:item_frame"']]) {
    contents.entity(tag(`{pos:[${pos}],blockPos:[0,0,0],nbt:{${data}}}`));
  }
  const {contents: {entities}, issues} = contents.result();
  expect(entities).toEqual([expect.objectContaining({type: "je2be:marker", pos: {x: 1.5, y: 0, z: 2.5}, rot: {x: 0, y: 30}, tags: ["a"]})]);
  expect(Object.keys(entities[0]!)).not.toContain("uuid");
  expect(issues).toEqual([{kind: "lost", entity: true, reason: expect.stringMatching(/item_frame.*（2 件）$/)}]);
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
