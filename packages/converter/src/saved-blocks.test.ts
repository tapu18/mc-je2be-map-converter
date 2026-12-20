import { nbt, nbtToPlain, parseSnbt, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { savedBlocksInChunk, upgradePotSherds, type SavedBlocks } from "./saved-blocks.ts";

const inspect = (...blockEntities: string[]): SavedBlocks => {
  const found: SavedBlocks = {issues: [], pots: []};
  savedBlocksInChunk(nbt.compound({block_entities: nbt.list("compound", blockEntities.map(source => parseSnbt(source) as NbtCompound))}), "minecraft:overworld", found);
  return found;
};

it("reports open lectern pages and loot tables that Bedrock does not have (#952)", () => {
  expect(inspect(
    '{id:"minecraft:lectern",x:1,y:2,z:3,Page:4,Book:{id:"minecraft:written_book"}}',
    '{id:"minecraft:lectern",x:2,y:2,z:3,Page:0,Book:{id:"minecraft:written_book"}}',
    '{id:"minecraft:lectern",x:3,y:2,z:3,Page:-1}',
    '{id:"minecraft:chest",x:4,y:2,z:3,LootTable:"item:garage"}',
    '{id:"minecraft:chest",x:5,y:2,z:3,LootTable:"chests/simple_dungeon"}',
    '{id:"minecraft:barrel",x:6,y:2,z:3,LootTable:"minecraft:chests/village/village_fisher"}',
    '{id:"minecraft:decorated_pot",x:7,y:2,z:3,LootTable:"item:garage"}',
    '{id:"minecraft:decorated_pot",x:8,y:2,z:3,LootTable:"minecraft:pots/trial_chambers/corridor"}',
    '{id:"minecraft:chest",x:9,y:2,z:3,LootTable:""}',
  )).toEqual({
    issues: [
      {kind: "lectern_page", dimension: "minecraft:overworld", pos: [1, 2, 3], block: "minecraft:lectern", detail: "5 ページ目"},
      {kind: "loot_table", dimension: "minecraft:overworld", pos: [4, 2, 3], block: "minecraft:chest", detail: "item:garage（BE にないルートテーブル）"},
      {kind: "loot_table", dimension: "minecraft:overworld", pos: [6, 2, 3], block: "minecraft:barrel", detail: "minecraft:chests/village/village_fisher（BE にないルートテーブル）"},
      {kind: "loot_table", dimension: "minecraft:overworld", pos: [7, 2, 3], block: "minecraft:decorated_pot", detail: "item:garage（BE にないルートテーブル）"},
    ],
    pots: [{dimension: "minecraft:overworld", pos: [8, 2, 3], table: "minecraft:pots/trial_chambers/corridor"}],
  });
});

it("gives pots of chunks saved before 26.3 the form that Chunker expects of the world (#952)", () => {
  const pot = () => parseSnbt('{id:"minecraft:decorated_pot",sherds:["a","b","c","d"]}') as NbtCompound;
  const upgraded = pot();
  expect(upgradePotSherds(upgraded, 5023)).toBe(true);
  expect(nbtToPlain(upgraded)).toMatchObject({sherds: {back: {id: "a"}, left: {id: "b"}, right: {id: "c"}, front: {id: "d"}}});
  expect(upgradePotSherds(upgraded, 5023)).toBe(false);
  expect(upgradePotSherds(pot(), 4903)).toBe(false);
});
