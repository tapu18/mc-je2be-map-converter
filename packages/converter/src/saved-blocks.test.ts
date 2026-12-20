import { nbt, nbtToPlain, parseSnbt, type NbtCompound } from "@je2be/core";
import { expect, it } from "vitest";
import { savedBlocksInChunk, upgradePotSherds, type SavedBlocks } from "./saved-blocks.ts";

const inspect = (...blockEntities: string[]): SavedBlocks => {
  const found: SavedBlocks = {issues: [], loot: []};
  savedBlocksInChunk(nbt.compound({block_entities: nbt.list("compound", blockEntities.map(source => parseSnbt(source) as NbtCompound))}), "minecraft:overworld", found);
  return found;
};

it("finds open lectern pages (#952) and containers that were not opened yet (#1132)", () => {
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
    ],
    loot: [
      [4, "chest", "item:garage"], [5, "chest", "minecraft:chests/simple_dungeon"], [6, "barrel", "minecraft:chests/village/village_fisher"],
      [7, "decorated_pot", "item:garage"], [8, "decorated_pot", "minecraft:pots/trial_chambers/corridor"],
    ].map(([x, block, table]) => ({dimension: "minecraft:overworld", pos: [x, 2, 3], block: `minecraft:${block}`, table, large: false})),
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
