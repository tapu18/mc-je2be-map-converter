import { expect, it } from "vitest";
import type { ChunkPosition } from "./java-world.ts";
import { planSavedForceload } from "./saved-forceload.ts";

const overworld = "minecraft:overworld";
const nether = "minecraft:the_nether";

it("merges adjacent chunks without filling holes or crossing dimensions", () => {
  const chunks = [{x: -2, z: 3}, {x: -1, z: 3}, {x: -2, z: 4}, {x: -1, z: 4}, {x: 0, z: 5}];
  const input = new Map([[overworld, chunks], [nether, [chunks[0]!]]]);
  const plan = planSavedForceload(input, () => 0);
  expect(plan.areas).toEqual([
    {dimension: "overworld", min: {x: -2, z: 3}, max: {x: -1, z: 4}},
    {dimension: "overworld", min: {x: 0, z: 5}, max: {x: 0, z: 5}},
    {dimension: "nether", min: {x: -2, z: 3}, max: {x: -2, z: 3}},
  ]);
  expect(planSavedForceload(new Map([[nether, [chunks[0]!]], [overworld, [...chunks].reverse()]]), () => 0).areas)
    .toEqual(plan.areas);
});

it("splits filled rectangles at 99 chunks and stops at 300 across dimensions", () => {
  const line = (z: number) => Array.from({length: 200}, (_, x) => ({x, z}));
  const {areas, report} = planSavedForceload(new Map([[overworld, line(1)], [nether, line(2)]]), () => 0);
  const sizes = areas.map(({min, max}) => (max.x - min.x + 1) * (max.z - min.z + 1));
  expect(sizes).toEqual([99, 99, 2, 99, 1]);
  expect(report).toEqual({areas: 5, scheduled: 300, errors: [], omitted: [
    {dimension: nether, reason: "capacity", count: 100, min: {x: 100, z: 2}, max: {x: 199, z: 2}},
  ]});
});

it("prioritizes command blocks then entities when disjoint chunks exceed ten areas", () => {
  const isolated = Array.from({length: 12}, (_, i) => ({x: i * 2, z: 0}));
  const custom = [{x: -4, z: 9}];
  const input = new Map([[overworld, isolated], ["fixture:custom", custom]]);
  const {areas, report} = planSavedForceload(input, (_dimension, {x}: ChunkPosition) => x === 22 ? 2 : x === 20 ? 1 : 0);
  expect(areas.map(area => area.min.x)).toEqual([22, 20, 0, 2, 4, 6, 8, 10, 12, 14]);
  expect(report.omitted).toEqual([
    {dimension: "fixture:custom", reason: "custom_dimension", count: 1, min: custom[0], max: custom[0]},
    {dimension: overworld, reason: "capacity", count: 2, min: {x: 16, z: 0}, max: {x: 18, z: 0}},
  ]);
});

it("keeps a filled room together when its priority chunk is in the interior", () => {
  const room = Array.from({length: 25}, (_, i) => ({x: i % 5 - 2, z: Math.floor(i / 5) - 2}));
  const {areas} = planSavedForceload(new Map([[overworld, room]]), (_dimension, {x, z}) => x === 0 && z === 0 ? 2 : 0);
  expect(areas).toEqual([{dimension: "overworld", min: {x: -2, z: -2}, max: {x: 2, z: 2}}]);
});
