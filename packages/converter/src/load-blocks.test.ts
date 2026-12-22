import { readFileSync } from "node:fs";
import { nbt, parseSnbt, structureName, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { loadBlocksInChunk, powersLoadBlock, unavailableTemplates } from "./load-blocks.ts";

const chunk = (blockEntity: string, mode = "load") => nbt.compound({
  DataVersion: nbt.int(5023),
  sections: nbt.list("compound", [parseSnbt(`{Y:0b,block_states:{palette:[{Name:"minecraft:structure_block",Properties:{mode:"${mode}"}}]}}`) as NbtCompound]),
  block_entities: nbt.list("compound", [parseSnbt(blockEntity) as NbtCompound]),
});
const read = (more: string, mode?: string) => loadBlocksInChunk(chunk(`{id:"minecraft:structure_block",x:1,y:2,z:3,mode:"LOAD"${more}}`, mode), "minecraft:overworld");

it("reads the saved settings of a LOAD block (#1048)", () => {
  expect(read(',name:"rooms/a",posX:-60,posY:4,posZ:2,rotation:"CLOCKWISE_180",mirror:"FRONT_BACK",ignoreEntities:0b,powered:1b')).toEqual({issues: [], table: [["minecraft:overworld 1 2 3", {
    name: "minecraft:rooms/a", offset: [-48, 4, 2], rotation: "180", mirror: "front_back", ignoreEntities: false, powered: true,
  }]]});
  expect(read("").table[0]![1]).toEqual({name: "", offset: [0, 1, 0], rotation: "none", mirror: "none", ignoreEntities: true, powered: false});
});

it("leaves blocks that Java would not load", () => {
  expect(read(',name:"a"', "save")).toEqual({table: [], issues: []});
  expect(loadBlocksInChunk(chunk('{id:"minecraft:structure_block",x:1,y:2,z:3,mode:"SAVE",name:"a"}'), "minecraft:overworld")).toEqual({table: [], issues: []});
});

it("reports an integrity that drops random blocks", () => {
  const {table, issues} = read(',name:"a",integrity:0.5f');
  expect(table).toEqual([]);
  expect(issues).toEqual([expect.objectContaining({kind: "settings", where: "minecraft:overworld 1 2 3", subject: "minecraft:a"})]);
});

it("finds commands that can power a block", () => {
  for (const command of ["setblock 1 2 3 redstone_block", "/setblock 1 2 3 minecraft:redstone_block", "execute if score a b matches 1 run setblock ~ ~1 ~ redstone_block", "fill 1 2 3 4 5 6 redstone_block", "clone 1 2 3 4 5 6 7 8 9"]) expect(powersLoadBlock(command), command).toBe(true);
  for (const command of ["setblock 1 2 3 air", "say setblock redstone_block", "give @s redstone_block"]) expect(powersLoadBlock(command), command).toBe(false);
});

it("reports the templates that are missing from the converted world", () => {
  const {table} = read(',name:"probe:none"');
  const named = {templates: [["probe:a", "je2be:a"]] as [string, string][], failed: [{id: "probe:bad", path: "data/probe/structure/bad.nbt", reason: "broken"}]};
  expect(unavailableTemplates(table, named).map(({kind, subject}) => [kind, subject])).toEqual([["template", "probe:bad"], ["template", "probe:none"]]);
  expect(unavailableTemplates(read(',name:"probe:a"').table, {...named, failed: []})).toEqual([]);
  expect(unavailableTemplates(read("").table, {...named, failed: []})).toEqual([]);
});

const java = JSON.parse(readFileSync(new URL("../../../poc/structure-block/results.java.json", import.meta.url), "utf8")) as {names: Record<string, {name: string}>};

it("keeps the same name as Java for every recorded value (#1048)", () => {
  const names = Object.entries(java.names);
  expect(names.length).toBeGreaterThan(10);
  for (const [value, {name}] of names) expect(structureName(parseSnbt(value)), value).toBe(JSON.parse(name));
  expect(structureName(undefined)).toBe("");
});
