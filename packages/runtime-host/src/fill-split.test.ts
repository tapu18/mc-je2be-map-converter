import { expect, it, vi } from "vitest";
import { blockBox, fillBox, splitBox, volume, writable } from "./fill-split.ts";

const dimension = vi.hoisted(() => ({heightRange: {min: -64, max: 320}, isChunkLoaded: vi.fn(({x}: {x: number}) => x < 64)}));
vi.mock("@minecraft/server", () => ({world: {getDimension: () => dimension}}));

it("covers a large box with disjoint boxes within the limit", () => {
  const box = blockBox([[20.5, 3, -54], [-9, -29, -100]]);
  expect(box).toEqual({from: [-9, -29, -100], to: [20, 3, -54]});
  for (const limit of [32768, 1000, 1]) {
    const parts = splitBox(box, limit);
    expect(Math.max(...parts.map(volume))).toBeLessThanOrEqual(limit);
    const seen = new Set<string>();
    for (const {from, to} of parts) for (let x = from[0]; x <= to[0]; x++) for (let y = from[1]; y <= to[1]; y++) for (let z = from[2]; z <= to[2]; z++) seen.add(`${x} ${y} ${z}`);
    expect(parts.reduce((sum, part) => sum + volume(part), 0)).toBe(volume(box));
    expect(seen.size).toBe(volume(box));
  }
  const small = blockBox([[0, 0, 0], [31, 31, 31]]);
  expect(splitBox(small)).toEqual([small]);
});

it("moves a BE fill to another box and keeps the rest", () => {
  expect(fillBox('fill ~ ~ ~ ^1 ^ ^ minecraft:a ["s"="$&"] replace minecraft:b', {from: [1, -2, 3], to: [4, 5, 6]})).toBe('fill 1 -2 3 4 5 6 minecraft:a ["s"="$&"] replace minecraft:b');
});

it("needs every chunk and the height range", () => {
  expect(writable("overworld", {from: [0, -64, 0], to: [63, 319, 40]})).toBe(true);
  expect(writable("overworld", {from: [0, 0, 0], to: [64, 1, 1]})).toBe(false);
  expect(writable("overworld", {from: [0, -65, 0], to: [1, 1, 1]})).toBe(false);
  expect(writable("overworld", {from: [0, 0, 0], to: [1, 320, 1]})).toBe(false);
});
