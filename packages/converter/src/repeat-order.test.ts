import { expect, it } from "vitest";
import { parseSnbt, type NbtCompound } from "@je2be/core";
import { savedRepeatOrder } from "./repeat-order.ts";

const repeat = "minecraft:repeating_command_block";
const chunk = (...ticks: [x: number, t?: number, id?: string][]) => parseSnbt(
  `{block_ticks:[${ticks.map(([x, t = 1, id = repeat]) => `{i:"${id}",p:0,t:${t},x:${x},y:-60,z:3}`).join(",")}]}`) as NbtCompound;
const heads = [1, 2, 3].map(x => ({ pos: [x, -60, 3] as const }));
const order = (saved: NbtCompound | undefined) => savedRepeatOrder(saved, heads).map(({ pos }) => pos[0]);

it("orders repeaters by their saved block ticks", () => {
  expect(order(chunk([3], [1], [2]))).toEqual([3, 1, 2]);
  // Ticks of other blocks and of repeaters outside the heads do not matter.
  expect(order(chunk([2, 5, "minecraft:water"], [9, 4], [2], [3], [1]))).toEqual([2, 3, 1]);
});

it("leaves out repeaters whose order is unknown", () => {
  expect(order(chunk([3], [1]))).toEqual([3, 1]);
  expect(order(chunk([3], [1, 2], [2]))).toEqual([]);
  expect(order(chunk())).toEqual([]);
  expect(order(undefined)).toEqual([]);
  expect(order(parseSnbt("{}") as NbtCompound)).toEqual([]);
});
