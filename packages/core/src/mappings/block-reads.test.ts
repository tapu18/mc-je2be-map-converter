import { expect, it } from "vitest";
import { bedrockIdsReading, blockReadLookup, compactBlockReads, isCompactBlockReads } from "./block-reads.ts";
import type { BlockReadMappings } from "./mappings.ts";

const table: BlockReadMappings = {
  "minecraft:air": [[{}, "minecraft:air", {}], [{}, "minecraft:cave_air", {}], [{}, "minecraft:void_air", {}]],
  "minecraft:oak_stairs": [
    [{upside_down_bit: false, weirdo_direction: 0}, "minecraft:oak_stairs", {facing: "east", half: "bottom", waterlogged: "false"}],
    [{upside_down_bit: false, weirdo_direction: 0}, "minecraft:oak_stairs", {facing: "east", half: "bottom", waterlogged: "true"}],
  ],
  "minecraft:stone": [[{}, "minecraft:stone", {}]],
  "minecraft:wool": [[{color: "1"}, "minecraft:orange_wool", {}], [{color: 1}, "minecraft:magenta_wool", {}]],
};

it("decodes every row of the compact table as written, keeping value types and order", () => {
  const compact = JSON.parse(JSON.stringify(compactBlockReads(table)));
  expect(isCompactBlockReads(compact)).toBe(true);
  expect(isCompactBlockReads(table)).toBe(false);
  const lookup = blockReadLookup(compact);
  expect(lookup.partial).toBe(false);
  for (const id of Object.keys(table)) expect(lookup.rows(id)).toEqual(table[id]);
  expect(lookup.rows("minecraft:barrier")).toBeUndefined();
  expect(lookup.rows("constructor")).toBeUndefined();
});

it("keeps all rows of the BE IDs that a Java block can be read from", () => {
  const ids = bedrockIdsReading(table, new Set(["minecraft:cave_air"]));
  expect([...ids]).toEqual(["minecraft:air"]);
  const lookup = blockReadLookup(JSON.parse(JSON.stringify(compactBlockReads(table, ids))));
  expect(lookup.partial).toBe(true);
  expect(lookup.rows("minecraft:air")).toEqual(table["minecraft:air"]);
  expect(lookup.rows("minecraft:stone")).toBeUndefined();
});

it("reads hand-written tables as they are", () => {
  const lookup = blockReadLookup(table);
  expect(lookup.rows("minecraft:stone")).toBe(table["minecraft:stone"]);
  expect(lookup.partial).toBe(false);
  expect(blockReadLookup(undefined).rows("minecraft:stone")).toBeUndefined();
});
