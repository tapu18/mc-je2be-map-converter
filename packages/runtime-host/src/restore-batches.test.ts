import { expect, it } from "vitest";
import type { PlacedEntity } from "@je2be/core/host";
import { restoreBatches } from "./restore-batches.ts";

const entity = (x: number, z: number, dimension = "overworld"): PlacedEntity => ({
  type: "minecraft:armor_stand", dimension, pos: {x, y: 64, z}, rot: {x: 0, y: 0},
  tags: [], equipment: [], scores: [], persistent: true,
});

it("keeps checkpoint indices in input order and limits both sides to eight chunks", () => {
  expect([...restoreBatches([
    entity(-113, -128), entity(-113, -1), entity(-1, -1), entity(-1, -1),
    entity(0, -1), entity(0, 128), entity(0, 128, "the_end"),
  ])]).toEqual([
    {start: 0, end: 4, dimension: "overworld", min: {x: -8, z: -8}, max: {x: -1, z: -1}},
    {start: 4, end: 5, dimension: "overworld", min: {x: 0, z: -1}, max: {x: 0, z: -1}},
    {start: 5, end: 6, dimension: "overworld", min: {x: 0, z: 8}, max: {x: 0, z: 8}},
    {start: 6, end: 7, dimension: "the_end", min: {x: 0, z: 8}, max: {x: 0, z: 8}},
  ]);
  expect([...restoreBatches([])]).toEqual([]);
});
