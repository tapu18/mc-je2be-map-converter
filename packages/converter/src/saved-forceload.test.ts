import { expect, it } from "vitest";
import type { ChunkPosition } from "./java-world.ts";
import { planSavedForceload } from "./saved-forceload.ts";

const overworld = "minecraft:overworld";
const nether = "minecraft:the_nether";

const room = (x: number, z: number, width: number, depth: number): ChunkPosition[] =>
  Array.from({length: width * depth}, (_, i) => ({x: x + i % width, z: z + Math.floor(i / width)}));
const size = ({min, max}: {min: ChunkPosition; max: ChunkPosition}) => (max.x - min.x + 1) * (max.z - min.z + 1);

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
  const sizes = areas.map(size);
  expect(sizes).toEqual([99, 99, 99, 3]);
  expect(report).toEqual({areas: 4, scheduled: 300, errors: [], omitted: [
    {dimension: overworld, reason: "capacity", count: 2, min: {x: 198, z: 1}, max: {x: 199, z: 1}},
    {dimension: nether, reason: "capacity", count: 98, min: {x: 102, z: 2}, max: {x: 199, z: 2}},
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
  const {areas} = planSavedForceload(new Map([[overworld, room(-2, -2, 5, 5)]]), (_dimension, {x, z}) => x === 0 && z === 0 ? 2 : 0);
  expect(areas).toEqual([{dimension: "overworld", min: {x: -2, z: -2}, max: {x: 2, z: 2}}]);
});

it("covers scattered command blocks before empty chunks use up the 300-chunk limit", () => {
  const chunks = room(0, 0, 25, 20);
  const isCommand = ({x, z}: ChunkPosition) => [2, 12, 22].includes(x) && [2, 3, 10, 11, 17, 18].includes(z);
  const {areas, report} = planSavedForceload(new Map([[overworld, chunks]]), (_dimension, pos) => isCommand(pos) ? 2 : 0);
  const covering = (pos: ChunkPosition) => areas.filter(({min, max}) =>
    pos.x >= min.x && pos.x <= max.x && pos.z >= min.z && pos.z <= max.z).length;
  expect(chunks.filter(isCommand).map(covering)).toEqual(Array(18).fill(1));
  expect(chunks.every(pos => covering(pos) <= 1)).toBe(true);
  expect(areas.length).toBeLessThanOrEqual(10);
  expect(Math.max(...areas.map(size))).toBeLessThanOrEqual(99);
  expect(areas.reduce((sum, area) => sum + size(area), 0)).toBe(report.scheduled);
  expect(report.scheduled).toBe(300);
  expect(report.omitted.map(({count}) => count)).toEqual([200]);
});

it("gives the ten areas to large regions before small northern islands", () => {
  const islands = Array.from({length: 12}, (_, i) => room(i * 6, 0, i % 4 + 1, 1)).flat();
  const regions = Array.from({length: 4}, (_, i) => room(i * 6, 10, 5, 5)).flat();
  const {areas, report} = planSavedForceload(new Map([[overworld, [...islands, ...regions]]]), () => 1);
  expect(areas.map(size)).toEqual([25, 25, 25, 25, 4, 4, 4, 3, 3, 3]);
  expect(report).toMatchObject({areas: 10, scheduled: 121, omitted: [{count: 9, reason: "capacity"}]});
});
