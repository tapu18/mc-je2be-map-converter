import { expect, it } from "vitest";
import type { BlockState } from "@je2be/core";
import { inputAttachment, inputGroups } from "./input-order.ts";

const dim = "minecraft:overworld";
const head = (name: string, pos: [number, number, number]) => ({ name, dimension: dim, pos });

it("finds the block each input component powers strongly", () => {
  expect(inputAttachment({ name: "minecraft:stone_button", properties: { face: "wall", facing: "south" } })).toEqual([0, 0, -1]);
  expect(inputAttachment({ name: "minecraft:lever", properties: { face: "floor", facing: "east" } })).toEqual([0, -1, 0]);
  expect(inputAttachment({ name: "minecraft:oak_button", properties: { face: "ceiling", facing: "north" } })).toEqual([0, 1, 0]);
  expect(inputAttachment({ name: "minecraft:heavy_weighted_pressure_plate", properties: { power: "0" } })).toEqual([0, -1, 0]);
  expect(inputAttachment({ name: "minecraft:redstone_block", properties: {} })).toBeUndefined();
});

// impulse-order.servers.test.ts: Java runs the input's neighbors west, east, down, up, north, south,
// then the attached block's neighbors in the same order.
it("orders impulse heads around an input in Java's two update sweeps", () => {
  const blocks = new Map<string, BlockState>([["10,5,10", { name: "minecraft:lever", properties: { face: "wall", facing: "south" } }]]);
  const at = (_: string, pos: [number, number, number]) => blocks.get(pos.join(","));
  const heads = [
    head("N", [10, 5, 9]), head("U2", [10, 6, 9]), head("W2", [9, 5, 9]), head("S", [10, 5, 11]),
    head("D", [10, 4, 10]), head("E", [11, 5, 10]), head("far", [12, 5, 10]), head("W", [9, 5, 10]),
  ];
  const groups = inputGroups(heads, at);
  expect(groups).toHaveLength(1);
  expect(groups[0]!.input).toEqual([10, 5, 10]);
  expect(groups[0]!.heads.map(h => h.name)).toEqual(["W", "E", "D", "N", "S", "W2", "U2"]);
});

it("ignores an input with one head and blocks next to a block the input is not attached to", () => {
  const blocks = new Map<string, BlockState>([["0,0,0", { name: "minecraft:stone_button", properties: { face: "floor", facing: "north" } }]]);
  const at = (_: string, pos: [number, number, number]) => blocks.get(pos.join(","));
  // [1,0,0] is next to the button; [2,0,0] is next to [1,0,0], which the button is not attached to.
  expect(inputGroups([head("a", [1, 0, 0]), head("b", [2, 0, 0])], at)).toEqual([]);
});
